-- Migration 13: (1) access that ended can be given again on the same day, (2) residents read published announcements.

-- ---------- 1. Access given again ----------
-- Only active access must be unique. An ended row stays as history and no longer blocks a new one.
drop index b360.memberships_no_duplicates;
create unique index memberships_no_duplicates on b360.memberships (org_id, coalesce(building_id, ''), user_id, role, coalesce(unit, ''), valid_from) where revoked_at is null;
create or replace function b360.grant_membership(p_org uuid, p_building text, p_user uuid, p_role text, p_unit text default null, p_valid_from date default current_date, p_valid_to date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  if p_role = 'platform_ops' then perform b360.fail('FORBIDDEN', 'platform operators cannot be granted through the API'); end if;
  if not exists (select 1 from auth.users u where u.id = p_user) then perform b360.fail('NOT_FOUND', 'unknown user', '02000'); end if;
  if p_building is not null and not exists (select 1 from b360.buildings b where b.org_id = p_org and b.id = p_building) then perform b360.fail('NOT_FOUND', 'unknown building', '02000'); end if;
  insert into b360.memberships(org_id, building_id, user_id, role, unit, valid_from, valid_to, created_by)
    values (p_org, p_building, p_user, p_role, p_unit, coalesce(p_valid_from, current_date), p_valid_to, auth.uid())
    returning id into v_id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail)
    values (p_org, p_building, auth.uid(), 'membership.grant', jsonb_build_object('membership', v_id, 'user', p_user, 'role', p_role, 'unit', p_unit));
  return v_id;
exception when unique_violation then
  perform b360.fail('ALREADY_GRANTED', 'this person already has this access', '23505'); return null;
end $$;

-- ---------- 2. Announcements ----------
-- The text stays in the saved book, where management writes it. The server decides who reads it. These tables hold only what is not in the book.
create table b360.announcement_confirmations (
  org_id uuid not null, building_id text not null, announcement_id text not null, user_id uuid not null references auth.users (id) on delete cascade, at timestamptz not null default now(),
  primary key (org_id, building_id, announcement_id, user_id), foreign key (org_id, building_id) references b360.buildings (org_id, id) on delete restrict
);
create index announcement_confirmations_user on b360.announcement_confirmations (user_id);
create table b360.announcement_sent (
  org_id uuid not null, building_id text not null, announcement_id text not null, at timestamptz not null default now(),
  primary key (org_id, building_id, announcement_id), foreign key (org_id, building_id) references b360.buildings (org_id, id) on delete restrict
);
alter table b360.announcement_confirmations enable row level security; alter table b360.announcement_confirmations force row level security;
alter table b360.announcement_sent enable row level security; alter table b360.announcement_sent force row level security;
revoke all on b360.announcement_confirmations, b360.announcement_sent from public, anon, authenticated;

alter table b360.notifications drop constraint notifications_kind_check;
alter table b360.notifications add constraint notifications_kind_check check (kind in ('message', 'expense', 'payment', 'approval', 'meeting', 'vote', 'maintenance', 'emergency', 'announcement'));
create or replace function b360.connect_prefs_set(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare v_off text[] := array(select jsonb_array_elements_text(coalesce(p -> 'off', '[]')));
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not (v_off <@ array['message', 'expense', 'payment', 'approval', 'meeting', 'vote', 'maintenance', 'announcement']) then perform b360.fail('BAD_INPUT', 'emergency notices cannot be turned off', '22023'); end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p ->> 'tz') then perform b360.fail('BAD_INPUT', 'unknown time zone', '22023'); end if;
  insert into b360.connect_prefs(user_id, off, quiet_from, quiet_to, tz, preview, visible, display_name, lang)
    values (auth.uid(), v_off, (p ->> 'quietFrom')::time, (p ->> 'quietTo')::time, p ->> 'tz', coalesce((p ->> 'preview')::boolean, false), coalesce((p ->> 'visible')::boolean, false), nullif(btrim(p ->> 'name'), ''), coalesce(p ->> 'lang', 'el'))
    on conflict (user_id) do update set off = excluded.off, quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to, tz = excluded.tz, preview = excluded.preview, visible = excluded.visible, display_name = excluded.display_name, lang = excluded.lang;
end $$;

-- The clock of the building. The book is untrusted input, so an unknown time zone counts as UTC.
create function b360.building_clock(p_snapshot jsonb, p_now timestamptz) returns timestamp language sql stable set search_path = '' as $$
  select p_now at time zone coalesce((select z.name from pg_catalog.pg_timezone_names z where z.name = p_snapshot ->> 'timezone' limit 1), 'UTC')
$$;
-- Published today or earlier and not expired. The same rule as Community.announcements in the shared TypeScript core.
create function b360.announcements_visible(p_snapshot jsonb, p_now timestamptz default now()) returns setof jsonb language plpgsql stable set search_path = '' as $$
declare l jsonb := p_snapshot #> '{ext,community,announcements}'; d text;
begin
  if l is null or jsonb_typeof(l) <> 'array' or jsonb_array_length(l) = 0 then return; end if;
  d := b360.building_clock(p_snapshot, p_now)::date::text;
  return query select a from jsonb_array_elements(l) a
    where jsonb_typeof(a) = 'object' and a ->> 'id' is not null and coalesce(a ->> 'draft', 'false') <> 'true' and coalesce(a ->> 'publishOn', '') <= d and (a ->> 'expires' is null or a ->> 'expires' > d);
end $$;
-- An unknown audience reaches nobody.
create function b360.announcement_roles(p_audience text) returns text[] language sql immutable set search_path = '' as $$
  select case p_audience when 'all' then array['owner', 'tenant'] when 'owners' then array['owner'] when 'tenants' then array['tenant'] else '{}'::text[] end
$$;
create function b360.book_now(p_org uuid, p_building text) returns jsonb language sql stable security definer set search_path = '' as $$
  select snapshot from b360.book_versions where org_id = p_org and building_id = p_building order by version desc limit 1
$$;
create function b360.announcements_mine(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); r text[] := b360.my_roles(p_org, p_building);
begin
  if not r && array['owner', 'tenant'] then perform b360.fail('FORBIDDEN', 'residents only'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', q.a ->> 'id', 'title', left(q.a ->> 'title', 200), 'body', left(q.a ->> 'body', 8000), 'date', q.d, 'pinned', q.a ->> 'pinned' = 'true', 'requireConfirm', q.a ->> 'requireConfirm' = 'true',
      'confirmed', exists (select 1 from b360.announcement_confirmations c where c.org_id = p_org and c.building_id = p_building and c.announcement_id = q.a ->> 'id' and c.user_id = me)) order by q.a ->> 'pinned' = 'true' desc, q.d desc, q.a ->> 'id' desc)
    from (select a, coalesce(a ->> 'publishOn', left(a ->> 'at', 10)) d from b360.announcements_visible(b360.book_now(p_org, p_building)) a where b360.announcement_roles(a ->> 'audience') && r order by a ->> 'pinned' = 'true' desc, 2 desc limit 200) q), '[]'::jsonb);
end $$;
create function b360.announcement_confirm(p_org uuid, p_building text, p_id text) returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); x jsonb;
begin
  select a into x from b360.announcements_visible(b360.book_now(p_org, p_building)) a where a ->> 'id' = p_id and b360.announcement_roles(a ->> 'audience') && b360.my_roles(p_org, p_building) limit 1;
  if x is null then perform b360.fail('NOT_FOUND', 'unknown announcement', '02000'); end if;
  if x ->> 'requireConfirm' is distinct from 'true' then perform b360.fail('BAD_INPUT', 'no confirmation is asked', '22023'); end if;
  insert into b360.announcement_confirmations(org_id, building_id, announcement_id, user_id) values (p_org, p_building, p_id, me) on conflict do nothing;
end $$;
-- Management: how many people confirmed, of how many. No names.
create function b360.announcements_confirmed(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building);
begin
  if not b360.has_role(p_org, p_building, b360.read_roles()) then perform b360.fail('FORBIDDEN', 'management only'); end if;
  return coalesce((select jsonb_object_agg(a ->> 'id', jsonb_build_object('count', (select count(*) from b360.announcement_confirmations c where c.org_id = p_org and c.building_id = p_building and c.announcement_id = a ->> 'id'),
      'of', (select count(*) from b360.users_with(p_org, p_building, b360.announcement_roles(a ->> 'audience')))))
    from b360.announcements_visible(b360.book_now(p_org, p_building)) a where a ->> 'requireConfirm' = 'true'), '{}'::jsonb);
end $$;

-- One notice for each announcement, without its text. One with a publish date waits until 08:00 in the building.
create function b360.announcements_send(p_org uuid, p_building text, p_snapshot jsonb, p_now timestamptz, p_quiet boolean, p_by uuid) returns void language plpgsql security definer set search_path = '' as $$
declare a jsonb; u uuid; v_id text;
begin
  for a in select x from b360.announcements_visible(p_snapshot, p_now) x where p_quiet or x ->> 'publishOn' is null or extract(hour from b360.building_clock(p_snapshot, p_now)) >= 8 loop
    v_id := null;
    insert into b360.announcement_sent(org_id, building_id, announcement_id) values (p_org, p_building, a ->> 'id') on conflict do nothing returning announcement_id into v_id;
    if v_id is null or p_quiet then continue; end if;
    for u in select b360.users_with(p_org, p_building, b360.announcement_roles(a ->> 'audience')) loop
      if u is distinct from p_by then perform b360.notify_user(u, p_org, p_building, 'announcement', jsonb_build_object('announcement', v_id), 'n' || v_id); end if;
    end loop;
  end loop;
end $$;
create function b360.on_book_announcements() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform b360.announcements_send(new.org_id, new.building_id, new.snapshot, now(), new.version = 1, new.committed_by); -- the first version is an import, not news
  exception when others then -- a notice must never block the ledger
    insert into b360.server_audit(org_id, building_id, actor, action, detail) values (new.org_id, new.building_id, new.committed_by, 'notify.failed', jsonb_build_object('version', new.version, 'state', sqlstate, 'part', 'announcements'));
  end;
  return null;
end $$;
create trigger book_announcements after insert on b360.book_versions for each row execute function b360.on_book_announcements();
-- Every hour: announcements whose date arrived although nobody saved the book. One broken building does not stop the others.
create function b360.announcements_due(p_now timestamptz default now()) returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  for b in select distinct on (v.org_id, v.building_id) v.org_id, v.building_id, v.snapshot from b360.book_versions v order by v.org_id, v.building_id, v.version desc loop
    begin
      perform b360.announcements_send(b.org_id, b.building_id, b.snapshot, p_now, false, null);
    exception when others then raise warning 'announcements of one building failed: %', sqlstate;
    end;
  end loop;
end $$;
-- What is published already is not news.
do $$ begin perform b360.announcements_send(q.org_id, q.building_id, q.snapshot, now(), true, null) from (select distinct on (org_id, building_id) org_id, building_id, snapshot from b360.book_versions order by org_id, building_id, version desc) q; end $$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then perform cron.schedule('b360-announcements', '5 * * * *', 'select b360.announcements_due()'); end if;
end $$;

revoke execute on all functions in schema b360 from public, anon;
grant execute on function b360.announcements_mine(uuid, text), b360.announcement_confirm(uuid, text, text), b360.announcements_confirmed(uuid, text) to authenticated;
