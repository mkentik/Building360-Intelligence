-- Migration 14: (1) residents book common facilities on the server, (2) a debt reminder reaches only the person who owes.

alter table b360.notifications drop constraint notifications_kind_check;
alter table b360.notifications add constraint notifications_kind_check check (kind in ('message', 'expense', 'payment', 'approval', 'meeting', 'vote', 'maintenance', 'emergency', 'announcement', 'booking', 'reminder'));
create or replace function b360.connect_prefs_set(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare v_off text[] := array(select jsonb_array_elements_text(coalesce(p -> 'off', '[]')));
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not (v_off <@ array['message', 'expense', 'payment', 'approval', 'meeting', 'vote', 'maintenance', 'announcement', 'booking', 'reminder']) then perform b360.fail('BAD_INPUT', 'emergency notices cannot be turned off', '22023'); end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p ->> 'tz') then perform b360.fail('BAD_INPUT', 'unknown time zone', '22023'); end if;
  insert into b360.connect_prefs(user_id, off, quiet_from, quiet_to, tz, preview, visible, display_name, lang)
    values (auth.uid(), v_off, (p ->> 'quietFrom')::time, (p ->> 'quietTo')::time, p ->> 'tz', coalesce((p ->> 'preview')::boolean, false), coalesce((p ->> 'visible')::boolean, false), nullif(btrim(p ->> 'name'), ''), coalesce(p ->> 'lang', 'el'))
    on conflict (user_id) do update set off = excluded.off, quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to, tz = excluded.tz, preview = excluded.preview, visible = excluded.visible, display_name = excluded.display_name, lang = excluded.lang;
end $$;
-- The book is untrusted input: anything that is not a list counts as an empty list.
create function b360.items(p jsonb) returns setof jsonb language sql immutable set search_path = '' as $$
  select x from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) x where jsonb_typeof(x) = 'object'
$$;

-- ---------- 1. Bookings ----------
-- Facilities and rules stay in the saved book. New bookings live here, so two people can never take the same hour. Hours are those of the building.
create table b360.bookings (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, building_id text not null, facility_id text not null check (char_length(facility_id) between 1 and 64), unit text not null,
  user_id uuid not null references auth.users (id) on delete cascade, key uuid not null, day date not null, from_hour int not null check (from_hour between 0 and 23), to_hour int not null check (to_hour between 1 and 24),
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')), note text check (char_length(note) <= 300), cancelled_by uuid, cancelled_at timestamptz, created_at timestamptz not null default now(),
  check (from_hour < to_hour), unique (user_id, key), foreign key (org_id, building_id) references b360.buildings (org_id, id) on delete restrict
);
create index bookings_place on b360.bookings (org_id, building_id, facility_id, day);
alter table b360.bookings enable row level security; alter table b360.bookings force row level security;
revoke all on b360.bookings from public, anon, authenticated;

create function b360.booking_staff() returns text[] language sql immutable set search_path = '' as $$ select array['manager'] $$; -- booking:manage in the shared permission table
-- Active, bookable and with a complete rule. The same conditions as Maintenance.reserve in the shared TypeScript core.
create function b360.booking_facilities(p_snapshot jsonb) returns table (id text, name text, open int, close int, hours int, weekly int) language sql stable set search_path = '' as $$
  select q.id, q.name, q.r[1], q.r[2], q.r[3], q.r[4] from (
    select f ->> 'id' as id, left(f ->> 'name', 120) as name, array(select case when u.r ->> k ~ '^\d{1,3}$' then (u.r ->> k)::int end from unnest(array['openHour', 'closeHour', 'maxHours', 'maxPerUnitPerWeek']) with ordinality z(k, i) order by i) as r
    from b360.items(p_snapshot #> '{ext,config,facilities}') f cross join lateral (select p_snapshot #> array['ext', 'maintenance', 'bookingRules', f ->> 'id'] as r) u
    where f ->> 'active' = 'true' and f ->> 'bookable' = 'true' and f ->> 'id' is not null) q
  where array_position(q.r, null) is null and q.r[1] < q.r[2] and q.r[2] <= 24 and q.r[3] >= 1
$$;
-- Every confirmed booking: those made here and older ones that are only in the book.
create function b360.booking_taken(p_org uuid, p_building text, p_snapshot jsonb) returns table (id text, facility text, unit text, user_id uuid, day date, from_hour int, to_hour int, in_book boolean) language sql stable security definer set search_path = '' as $$
  select b.id::text, b.facility_id, b.unit, b.user_id, b.day, b.from_hour, b.to_hour, false from b360.bookings b where b.org_id = p_org and b.building_id = p_building and b.status = 'confirmed'
  union all
  select x ->> 'id', x ->> 'facilityId', x ->> 'unit', null, left(x ->> 'from', 10)::date, substr(x ->> 'from', 12, 2)::int, case when substr(x ->> 'to', 12, 2) = '00' then 24 else substr(x ->> 'to', 12, 2)::int end, true
  from b360.items(p_snapshot #> '{ext,maintenance,bookings}') x
  where x ->> 'status' = 'confirmed' and case when x ->> 'from' ~ '^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|1\d|2[0-8])T([01]\d|2[0-3]):' or x ->> 'from' ~ '^20\d\d-(0[13-9]|1[0-2])-(29|30)T([01]\d|2[0-3]):' or x ->> 'from' ~ '^20\d\d-(0[13578]|1[02])-31T([01]\d|2[0-3]):' then x ->> 'to' ~ '^20\d\d-\d\d-\d\dT([01]\d|2[0-3]):' else false end
$$;
create function b360.booking_add(p_org uuid, p_building text, p_facility text, p_unit text, p_day date, p_from int, p_to int, p_key uuid) returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); staff boolean := b360.has_role(p_org, p_building, b360.booking_staff()); s jsonb; f record; v_now timestamp; v_id uuid;
begin
  if not staff and not b360.my_roles(p_org, p_building) && array['owner', 'tenant'] then perform b360.fail('FORBIDDEN', 'residents and management only'); end if;
  if p_facility is null or p_unit is null or p_day is null or p_from is null or p_to is null or p_key is null or p_from < 0 or p_to > 24 or p_from >= p_to then perform b360.fail('BAD_INPUT', 'facility, unit, day and whole hours', '22023'); end if;
  if not staff and not p_unit = any (b360.my_units(p_org, p_building)) then perform b360.fail('NOT_YOUR_UNIT', 'book for your own unit'); end if;
  -- One at a time for a building, so the checks below see every earlier booking.
  perform pg_advisory_xact_lock(hashtextextended('booking:' || p_org || ':' || p_building, 0));
  select b.id into v_id from b360.bookings b where b.user_id = me and b.key = p_key;
  if v_id is not null then return v_id; end if;
  s := b360.book_now(p_org, p_building); v_now := b360.building_clock(s, now());
  if not exists (select 1 from b360.items(s -> 'units') u where u ->> 'code' = p_unit) then perform b360.fail('NOT_FOUND', 'unknown unit', '02000'); end if;
  select * into f from b360.booking_facilities(s) q where q.id = p_facility;
  if f.id is null then perform b360.fail('NOT_BOOKABLE', 'this facility cannot be booked', '22023'); end if;
  if p_day + make_interval(hours => p_from) <= v_now then perform b360.fail('PAST_BOOKING', 'this time has passed', '22023'); end if;
  if p_day > v_now::date + 90 then perform b360.fail('TOO_FAR', 'at most 90 days ahead', '22023'); end if;
  if p_from < f.open or p_to > f.close then perform b360.fail('CLOSED_HOURS', 'outside opening hours', '22023'); end if;
  if p_to - p_from > f.hours then perform b360.fail('TOO_LONG', 'longer than the limit', '22023'); end if;
  if exists (select 1 from b360.booking_taken(p_org, p_building, s) t where t.facility = p_facility and t.day = p_day and t.from_hour < p_to and p_from < t.to_hour) then perform b360.fail('SLOT_TAKEN', 'this time is taken', '23505'); end if;
  -- No seven days in a row may hold more than the limit of the unit.
  if exists (select 1 from generate_series(0, 6) g where (select count(*) from b360.booking_taken(p_org, p_building, s) t where t.facility = p_facility and t.unit = p_unit and t.day between p_day - g and p_day - g + 6) >= f.weekly) then perform b360.fail('LIMIT', 'weekly limit of the unit', '54000'); end if;
  if (select count(*) from b360.bookings b where b.user_id = me and b.created_at > now() - interval '1 day') >= 30 then perform b360.fail('TOO_MANY', 'at most 30 bookings a day', '54000'); end if;
  insert into b360.bookings(org_id, building_id, facility_id, unit, user_id, key, day, from_hour, to_hour) values (p_org, p_building, p_facility, p_unit, me, p_key, p_day, p_from, p_to) returning id into v_id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, me, 'booking.create', jsonb_build_object('booking', v_id, 'facility', p_facility, 'unit', p_unit));
  return v_id;
end $$;
-- The person who booked, or the management with a reason. The same answer for an unknown id and for a booking of others.
create function b360.booking_cancel(p_id uuid, p_note text) returns void language plpgsql security definer set search_path = '' as $$
declare b b360.bookings; v_note text := nullif(btrim(p_note), ''); own boolean;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  select * into b from b360.bookings where id = p_id for update;
  own := b.user_id = auth.uid() and cardinality(b360.my_roles(b.org_id, b.building_id)) > 0;
  if b.id is null or not (own or b360.has_role(b.org_id, b.building_id, b360.booking_staff())) then perform b360.fail('FORBIDDEN', 'not your booking'); end if;
  if b.status = 'cancelled' then perform b360.fail('ALREADY_CANCELLED', 'already cancelled', '55000'); end if;
  if b.day + make_interval(hours => b.from_hour) <= b360.building_clock(b360.book_now(b.org_id, b.building_id), now()) then perform b360.fail('PAST_BOOKING', 'this time has passed', '22023'); end if;
  if char_length(v_note) > 300 or (v_note is null and not own) then perform b360.fail('BAD_INPUT', 'a reason is required', '22023'); end if;
  update b360.bookings set status = 'cancelled', note = v_note, cancelled_by = auth.uid(), cancelled_at = now() where id = p_id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (b.org_id, b.building_id, auth.uid(), 'booking.cancel', jsonb_build_object('booking', b.id, 'own', own));
  if b.user_id <> auth.uid() and cardinality(b360.roles_of(b.user_id, b.org_id, b.building_id)) > 0 then perform b360.notify_user(b.user_id, b.org_id, b.building_id, 'booking', jsonb_build_object('booking', b.id), 'b' || b.id); end if;
end $$;
-- From today on. Residents see the bookings of others only as taken time, without unit or person.
create function b360.bookings_view(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); r text[] := b360.my_roles(p_org, p_building); staff boolean := r && b360.read_roles(); mine text[] := b360.my_units(p_org, p_building); s jsonb; d date;
begin
  if not staff and not r && array['owner', 'tenant'] then perform b360.fail('FORBIDDEN', 'residents and management only'); end if;
  s := b360.book_now(p_org, p_building); d := b360.building_clock(s, now())::date;
  return jsonb_build_object('today', d,
    'facilities', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'open', f.open, 'close', f.close, 'maxHours', f.hours, 'perWeek', f.weekly) order by f.name, f.id) from b360.booking_facilities(s) f), '[]'),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'facility', t.facility, 'day', t.day, 'from', t.from_hour, 'to', t.to_hour, 'unit', case when staff or t.unit = any (mine) then t.unit end, 'mine', t.user_id is not distinct from me and not t.in_book, 'inBook', t.in_book) order by t.day, t.from_hour, t.id)
      from (select * from b360.booking_taken(p_org, p_building, s) x where x.day >= d order by x.day, x.from_hour limit 1000) t), '[]'),
    'cancelled', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'facility', b.facility_id, 'day', b.day, 'from', b.from_hour, 'to', b.to_hour, 'note', b.note) order by b.day, b.from_hour) from b360.bookings b
      where b.org_id = p_org and b.building_id = p_building and b.user_id = me and b.status = 'cancelled' and b.cancelled_by <> me and b.day >= d), '[]'));
end $$;
create function b360.bookings_clean() returns void language sql security definer set search_path = '' as $$ delete from b360.bookings where day < current_date - 365 $$;

-- ---------- 2. Debt reminders ----------
-- The book says that a unit was reminded. The text of the book is never shown: the server computes what this one person owes now.
create table b360.reminder_log (
  org_id uuid not null, building_id text not null, reminder_id text not null, unit text not null, people int not null default 0, at timestamptz not null default now(),
  primary key (org_id, building_id, reminder_id), foreign key (org_id, building_id) references b360.buildings (org_id, id) on delete restrict
);
alter table b360.reminder_log enable row level security; alter table b360.reminder_log force row level security;
revoke all on b360.reminder_log from public, anon, authenticated;

-- Overdue amount of one person for one unit. A tenant owes the charges for tenants that fell due since the start of the access. Everything else belongs to the owner.
create function b360.overdue_of(p_org uuid, p_building text, p_snapshot jsonb, p_user uuid, p_unit text, out minor numeric, out since text) language sql stable security definer set search_path = '' as $$
  with m as (select x.user_id, x.role, x.valid_from from b360.memberships x where x.org_id = p_org and x.building_id = p_building and x.unit = p_unit and x.role in ('owner', 'tenant') and x.revoked_at is null and x.valid_from <= current_date and (x.valid_to is null or x.valid_to > current_date)),
  void as (select x ->> 'kind' as kind, x ->> 'targetId' as id from b360.items(p_snapshot -> 'reversals') x),
  paid as (select a ->> 'chargeId' as id, sum((a ->> 'amountMinor')::numeric) as amt from b360.items(p_snapshot -> 'payments') p, b360.items(p -> 'allocations') a
    where not exists (select 1 from void v where v.kind = 'payment' and v.id = p ->> 'id') and a ->> 'amountMinor' ~ '^\d{1,15}$' group by 1),
  due as (select c ->> 'dueDate' as d, (c ->> 'amountMinor')::numeric - coalesce(q.amt, 0) as amt, coalesce(c ->> 'payer', 'owner') as payer from b360.items(p_snapshot -> 'charges') c left join paid q on q.id = c ->> 'id'
    where c ->> 'unit' = p_unit and c ->> 'amountMinor' ~ '^\d{1,15}$' and c ->> 'dueDate' ~ '^\d{4}-\d\d-\d\d$' and c ->> 'dueDate' < b360.building_clock(p_snapshot, now())::date::text
      and not exists (select 1 from void v where v.kind = 'charge' and v.id = c ->> 'id')),
  own as (select due.d, due.amt from due where due.amt > 0 and case when due.payer = 'tenant' and exists (select 1 from m where m.role = 'tenant' and m.valid_from::text <= due.d)
      then exists (select 1 from m where m.user_id = p_user and m.role = 'tenant' and m.valid_from::text <= due.d)
      else exists (select 1 from m where m.user_id = p_user and m.role = 'owner') end)
  select coalesce(sum(own.amt), 0), min(own.d) from own
$$;
create function b360.reminders_send(p_org uuid, p_building text, p_snapshot jsonb, p_quiet boolean) returns void language plpgsql security definer set search_path = '' as $$
declare x jsonb; u uuid; v_id text; n int;
begin
  for x in select e from b360.items(p_snapshot #> '{ext,treasury,reminders}') e where char_length(e ->> 'id') between 1 and 64 and e ->> 'unit' is not null
      and not exists (select 1 from b360.reminder_log l where l.org_id = p_org and l.building_id = p_building and l.reminder_id = e ->> 'id') loop
    v_id := null; n := 0;
    insert into b360.reminder_log(org_id, building_id, reminder_id, unit) values (p_org, p_building, x ->> 'id', x ->> 'unit') on conflict do nothing returning reminder_id into v_id;
    if v_id is null or p_quiet or coalesce(p_snapshot #> '{ext,treasury,optOut}' ? (x ->> 'unit'), false)
      or exists (select 1 from b360.reminder_log l where l.org_id = p_org and l.building_id = p_building and l.unit = x ->> 'unit' and l.people > 0 and l.at > now() - interval '7 days') then continue; end if;
    for u in select b360.users_with(p_org, p_building, array['owner', 'tenant'], x ->> 'unit') loop
      if (select o.minor from b360.overdue_of(p_org, p_building, p_snapshot, u, x ->> 'unit') o) > 0 then
        perform b360.notify_user(u, p_org, p_building, 'reminder', jsonb_build_object('reminder', v_id), 'r' || v_id); n := n + 1;
      end if;
    end loop;
    update b360.reminder_log l set people = n where l.org_id = p_org and l.building_id = p_building and l.reminder_id = v_id;
  end loop;
end $$;
create function b360.on_book_reminders() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform b360.reminders_send(new.org_id, new.building_id, new.snapshot, new.version = 1); -- the first version is an import, not news
  exception when others then -- a notice must never block the ledger
    insert into b360.server_audit(org_id, building_id, actor, action, detail) values (new.org_id, new.building_id, new.committed_by, 'notify.failed', jsonb_build_object('version', new.version, 'state', sqlstate, 'part', 'reminders'));
  end;
  return null;
end $$;
create trigger book_reminders after insert on b360.book_versions for each row execute function b360.on_book_reminders();
-- Own units with a reminder and a debt that is still open. After the payment the entry disappears.
create function b360.reminders_mine(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); s jsonb;
begin
  if not b360.my_roles(p_org, p_building) && array['owner', 'tenant'] then perform b360.fail('FORBIDDEN', 'residents only'); end if;
  s := b360.book_now(p_org, p_building);
  return coalesce((select jsonb_agg(jsonb_build_object('unit', l.unit, 'at', l.at, 'overdueMinor', o.minor, 'since', o.since) order by l.unit)
    from (select g.unit, max(g.at) as at from b360.reminder_log g where g.org_id = p_org and g.building_id = p_building and g.people > 0 and g.unit = any (b360.my_units(p_org, p_building)) group by g.unit) l
    cross join lateral b360.overdue_of(p_org, p_building, s, me, l.unit) o where o.minor > 0), '[]'::jsonb);
end $$;
-- Management: which units were reminded and how many people got the notice. No names.
create function b360.reminders_sent(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building);
begin
  if not b360.has_role(p_org, p_building, b360.read_roles()) then perform b360.fail('FORBIDDEN', 'management only'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', q.reminder_id, 'unit', q.unit, 'at', q.at, 'people', q.people) order by q.at desc, q.unit)
    from (select * from b360.reminder_log l where l.org_id = p_org and l.building_id = p_building order by l.at desc limit 100) q), '[]'::jsonb);
end $$;
-- Reminders that are in a book already are not news.
do $$ begin perform b360.reminders_send(q.org_id, q.building_id, q.snapshot, true) from (select distinct on (org_id, building_id) org_id, building_id, snapshot from b360.book_versions order by org_id, building_id, version desc) q; end $$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then perform cron.schedule('b360-bookings-clean', '41 3 * * *', 'select b360.bookings_clean()'); end if;
end $$;

revoke execute on all functions in schema b360 from public, anon;
grant execute on function b360.booking_add(uuid, text, text, text, date, int, int, uuid), b360.booking_cancel(uuid, text), b360.bookings_view(uuid, text), b360.reminders_mine(uuid, text), b360.reminders_sent(uuid, text) to authenticated;
