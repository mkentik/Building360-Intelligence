-- Migration 8: platform administration, company administration, complexes and shared expenses on the server.
-- Platform operators see counts only. Suspended companies cannot change anything. A shared expense is split ONCE by the server
-- and each building posts its own share into its own ledger exactly once.
set search_path = '';

alter table b360.orgs add column status text not null default 'active' check (status in ('active', 'suspended'));
alter table b360.orgs add column status_reason text;

create table b360.platform_operators (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table b360.platform_operators enable row level security;
alter table b360.platform_operators force row level security; -- no policy: nobody reads it through the API; operators are added in SQL by the project owner

create table b360.platform_log (
  id     bigint generated always as identity primary key,
  at     timestamptz not null default now(),
  actor  uuid not null,
  action text not null,
  org_id uuid,
  reason text
);
alter table b360.platform_log enable row level security;
alter table b360.platform_log force row level security;
create trigger platform_log_append_only before update or delete on b360.platform_log for each row execute function b360.refuse_change();
create trigger platform_log_no_truncate before truncate on b360.platform_log for each statement execute function b360.refuse_change();

create table b360.complexes (
  org_id uuid not null references b360.orgs(id) on delete restrict,
  id     text not null check (id ~ '^[A-Za-z0-9._-]{1,64}$'),
  name   text not null check (char_length(name) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (org_id, id)
);
create table b360.complex_members (
  org_id      uuid not null,
  complex_id  text not null,
  building_id text not null,
  weight      bigint not null check (weight > 0),
  primary key (org_id, complex_id, building_id),
  foreign key (org_id, complex_id) references b360.complexes(org_id, id) on delete restrict,
  foreign key (org_id, building_id) references b360.buildings(org_id, id) on delete restrict
);
create table b360.shared_expenses (
  org_id      uuid not null,
  id          text not null check (id ~ '^[A-Za-z0-9:_-]{6,80}$'), -- the idempotency key
  complex_id  text not null,
  month       text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount_minor bigint not null check (amount_minor > 0),
  description text not null check (char_length(description) between 1 and 300),
  created_by  uuid not null,
  created_at  timestamptz not null default now(),
  primary key (org_id, id),
  foreign key (org_id, complex_id) references b360.complexes(org_id, id) on delete restrict
);
create table b360.shared_shares (
  org_id      uuid not null,
  shared_id   text not null,
  building_id text not null,
  amount_minor bigint not null check (amount_minor >= 0),
  primary key (org_id, shared_id, building_id),
  foreign key (org_id, shared_id) references b360.shared_expenses(org_id, id) on delete restrict,
  foreign key (org_id, building_id) references b360.buildings(org_id, id) on delete restrict
);
create table b360.shared_postings (
  org_id      uuid not null,
  shared_id   text not null,
  building_id text not null,
  expense_id  text not null,
  at          timestamptz not null default now(),
  primary key (org_id, shared_id, building_id),
  foreign key (org_id, shared_id, building_id) references b360.shared_shares(org_id, shared_id, building_id) on delete restrict
);
do $$ declare t text; begin
  foreach t in array array['complexes','complex_members','shared_expenses','shared_shares','shared_postings'] loop
    execute format('alter table b360.%I enable row level security', t);
    execute format('alter table b360.%I force row level security', t);
  end loop;
  foreach t in array array['complex_members','shared_expenses','shared_shares','shared_postings'] loop
    execute format('create trigger %I before update or delete on b360.%I for each row execute function b360.refuse_change()', t || '_append_only', t);
    execute format('create trigger %I before truncate on b360.%I for each statement execute function b360.refuse_change()', t || '_no_truncate', t);
  end loop;
end $$;

create function b360.is_operator() returns boolean language sql stable security definer set search_path = '' as $$
  select b360.is_aal2() and exists (select 1 from b360.platform_operators o where o.user_id = auth.uid())
$$;
revoke execute on function b360.is_operator() from public, anon, authenticated;

create function b360.require_active_org(p_org uuid) returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if exists (select 1 from b360.orgs o where o.id = p_org and o.status <> 'active') then perform b360.fail('ORG_SUSPENDED', 'this company is suspended'); end if;
end $$;
revoke execute on function b360.require_active_org(uuid) from public, anon, authenticated;

-- A suspended company cannot create buildings.
create or replace function b360.buildings_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform b360.require_active_org(new.org_id);
    if not b360.valid_address(new.address) then
      perform b360.fail('ADDRESS_REQUIRED', 'a building needs a full postal address: street, number, postal code, city and country', '23514');
    end if;
  else
    if new.id is distinct from old.id or new.org_id is distinct from old.org_id then
      perform b360.fail('ID_IMMUTABLE', 'the building id and organisation never change', '23514');
    end if;
    if old.address is not null and not b360.valid_address(new.address) then
      perform b360.fail('ADDRESS_REQUIRED', 'a building keeps a full postal address', '23514');
    end if;
  end if;
  if (new.lat_micro is null) <> (new.lon_micro is null) or abs(coalesce(new.lat_micro, 0)) > 90000000 or abs(coalesce(new.lon_micro, 0)) > 180000000 then
    perform b360.fail('INVALID_COORDINATE', 'latitude and longitude are required together, in micro-degrees', '23514');
  end if;
  return new;
end $$;

/* ---------------- platform operator ---------------- */
create function b360.platform_list_orgs() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_operator() then perform b360.fail('FORBIDDEN', 'platform operator with two-step sign-in required'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('orgId', o.id, 'name', o.name, 'status', o.status, 'reason', o.status_reason,
      'buildings', (select count(*) from b360.buildings b where b.org_id = o.id),
      'members', (select count(distinct m.user_id) from b360.memberships m where m.org_id = o.id and m.revoked_at is null)) order by o.created_at) from b360.orgs o), '[]'::jsonb);
end $$;
grant execute on function b360.platform_list_orgs() to authenticated;

create function b360.platform_create_org(p_name text, p_first_admin_email text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_org uuid;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_operator() then perform b360.fail('FORBIDDEN', 'platform operator with two-step sign-in required'); end if;
  if p_name is null or char_length(btrim(p_name)) = 0 then perform b360.fail('INVALID_NAME', 'a company needs a name', '22023'); end if;
  select u.id into v_user from auth.users u where lower(u.email) = lower(p_first_admin_email);
  if v_user is null then perform b360.fail('USER_NOT_FOUND', 'the first administrator must already have an account; nobody is invited from here', '22023'); end if;
  v_org := b360.bootstrap_org(btrim(p_name), v_user);
  insert into b360.platform_log(actor, action, org_id) values (auth.uid(), 'org.create', v_org);
  return v_org;
end $$;
grant execute on function b360.platform_create_org(text, text) to authenticated;

create function b360.platform_set_org_status(p_org uuid, p_status text, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_operator() then perform b360.fail('FORBIDDEN', 'platform operator with two-step sign-in required'); end if;
  if p_status not in ('active', 'suspended') then perform b360.fail('INVALID_STATUS', 'status must be active or suspended', '22023'); end if;
  if p_reason is null or char_length(btrim(p_reason)) < 5 then perform b360.fail('REASON_REQUIRED', 'a reason of at least 5 characters is required', '22023'); end if;
  update b360.orgs set status = p_status, status_reason = btrim(p_reason) where id = p_org;
  if not found then perform b360.fail('NOT_FOUND', 'unknown company', '02000'); end if;
  insert into b360.platform_log(actor, action, org_id, reason) values (auth.uid(), 'org.' || p_status, p_org, btrim(p_reason));
  insert into b360.server_audit(org_id, actor, action, detail) values (p_org, auth.uid(), 'org.' || p_status, jsonb_build_object('reason', btrim(p_reason)));
end $$;
grant execute on function b360.platform_set_org_status(uuid, text, text) to authenticated;

create function b360.platform_log_list() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_operator() then perform b360.fail('FORBIDDEN', 'platform operator with two-step sign-in required'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('at', l.at, 'actor', l.actor, 'action', l.action, 'orgId', l.org_id, 'reason', l.reason) order by l.id desc) from (select * from b360.platform_log order by id desc limit 200) l), '[]'::jsonb);
end $$;
grant execute on function b360.platform_log_list() to authenticated;

/* ---------------- company administration ---------------- */
create function b360.list_company(p_org uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  return jsonb_build_object(
    'status', (select o.status from b360.orgs o where o.id = p_org),
    'buildings', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'address', b.address, 'latMicro', b.lat_micro, 'lonMicro', b.lon_micro,
        'version', (select coalesce(max(v.version), 0) from b360.book_versions v where v.org_id = b.org_id and v.building_id = b.id),
        'members', (select count(distinct m.user_id) from b360.memberships m where m.org_id = b.org_id and m.building_id = b.id and m.revoked_at is null)) order by b.id)
        from b360.buildings b where b.org_id = p_org), '[]'::jsonb),
    'complexes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name,
        'members', (select jsonb_agg(jsonb_build_object('building', m.building_id, 'weight', m.weight) order by m.building_id) from b360.complex_members m where m.org_id = c.org_id and m.complex_id = c.id)) order by c.id)
        from b360.complexes c where c.org_id = p_org), '[]'::jsonb));
end $$;
grant execute on function b360.list_company(uuid) to authenticated;

create function b360.create_complex(p_org uuid, p_id text, p_name text, p_members jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare m record; n int := 0;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  perform b360.require_active_org(p_org);
  if jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members) < 2 then perform b360.fail('INVALID_COMPLEX', 'a complex needs at least two buildings', '22023'); end if;
  insert into b360.complexes(org_id, id, name) values (p_org, p_id, p_name);
  for m in select x ->> 'building' as b, x ->> 'weight' as w from jsonb_array_elements(p_members) x loop
    if m.w is null or m.w !~ '^[1-9][0-9]{0,12}$' then perform b360.fail('INVALID_COMPLEX', 'every building needs a positive whole weight', '22023'); end if;
    insert into b360.complex_members(org_id, complex_id, building_id, weight) values (p_org, p_id, m.b, m.w::bigint); -- the foreign key refuses a building of another company
    n := n + 1;
  end loop;
  insert into b360.server_audit(org_id, actor, action, detail) values (p_org, auth.uid(), 'complex.create', jsonb_build_object('id', p_id, 'buildings', n));
end $$;
grant execute on function b360.create_complex(uuid, text, text, jsonb) to authenticated;

/* ---------------- shared expenses ---------------- */
-- A manager of a member building records the expense. Separation of duties: an organisation administrator alone cannot.
create function b360.record_shared_expense(p_org uuid, p_complex text, p_key text, p_month text, p_amount bigint, p_description text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_b text[]; v_w bigint[]; v_tie int[]; v_amt bigint[]; n int; i int; v_off int; v_old b360.shared_expenses;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  perform b360.require_active_org(p_org);
  if p_amount is null or p_amount <= 0 or p_key !~ '^[A-Za-z0-9:_-]{6,80}$' or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then perform b360.fail('INVALID_SHARED_EXPENSE', 'amount, month or key is invalid', '22023'); end if;
  select array_agg(m.building_id order by m.building_id), array_agg(m.weight order by m.building_id) into v_b, v_w from b360.complex_members m where m.org_id = p_org and m.complex_id = p_complex;
  n := coalesce(array_length(v_b, 1), 0);
  if n = 0 then perform b360.fail('NOT_FOUND', 'unknown complex', '02000'); end if;
  if not exists (select 1 from unnest(v_b) b where b360.has_role(p_org, b, array['manager'])) then perform b360.fail('FORBIDDEN', 'a manager of a building in this complex is required'); end if;
  select * into v_old from b360.shared_expenses s where s.org_id = p_org and s.id = p_key;
  if found then
    if v_old.complex_id = p_complex and v_old.month = p_month and v_old.amount_minor = p_amount and v_old.description = p_description then
      return jsonb_build_object('id', p_key, 'repeat', true, 'shares', (select jsonb_object_agg(s.building_id, s.amount_minor) from b360.shared_shares s where s.org_id = p_org and s.shared_id = p_key));
    end if;
    perform b360.fail('IDEMPOTENCY_CONFLICT', 'this key was used for a different expense', '23505');
  end if;
  v_off := b360.month_index(p_month) % n;
  v_tie := (select array_agg(((g - 1 - v_off) % n + n) % n order by g) from generate_series(1, n) g);
  v_amt := b360.allocate_minor(p_amount, v_w, v_tie);
  insert into b360.shared_expenses(org_id, id, complex_id, month, amount_minor, description, created_by) values (p_org, p_key, p_complex, p_month, p_amount, p_description, auth.uid());
  for i in 1 .. n loop insert into b360.shared_shares(org_id, shared_id, building_id, amount_minor) values (p_org, p_key, v_b[i], v_amt[i]); end loop;
  insert into b360.server_audit(org_id, actor, action, detail) values (p_org, auth.uid(), 'shared.record', jsonb_build_object('id', p_key, 'complex', p_complex, 'amountMinor', p_amount));
  return jsonb_build_object('id', p_key, 'repeat', false, 'shares', (select jsonb_object_agg(s.building_id, s.amount_minor) from b360.shared_shares s where s.org_id = p_org and s.shared_id = p_key));
end $$;
grant execute on function b360.record_shared_expense(uuid, text, text, text, bigint, text) to authenticated;

-- Shares a building has not yet posted. Only people who may change that building see them.
create function b360.my_open_shares(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.has_role(p_org, p_building, array['manager', 'org_admin']) then perform b360.fail('FORBIDDEN', 'no role in this building'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('sharedId', s.shared_id, 'complex', e.complex_id, 'month', e.month, 'description', e.description, 'amountMinor', s.amount_minor) order by e.month, s.shared_id)
    from b360.shared_shares s join b360.shared_expenses e on e.org_id = s.org_id and e.id = s.shared_id
    where s.org_id = p_org and s.building_id = p_building and not exists (select 1 from b360.shared_postings p where p.org_id = s.org_id and p.shared_id = s.shared_id and p.building_id = s.building_id)), '[]'::jsonb);
end $$;
grant execute on function b360.my_open_shares(uuid, text) to authenticated;

-- The total of the shares equals the expense; every share is posted at most once.
create function b360.reconcile_complex(p_org uuid, p_complex text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not (b360.is_org_admin(p_org) or exists (select 1 from b360.complex_members m where m.org_id = p_org and m.complex_id = p_complex and b360.has_role(p_org, m.building_id, array['manager']))) then
    perform b360.fail('FORBIDDEN', 'organisation administrator or manager of a member building required');
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'month', e.month, 'amountMinor', e.amount_minor,
      'sharesMinor', (select coalesce(sum(s.amount_minor), 0) from b360.shared_shares s where s.org_id = e.org_id and s.shared_id = e.id),
      'buildings', (select count(*) from b360.shared_shares s where s.org_id = e.org_id and s.shared_id = e.id),
      'posted', (select count(*) from b360.shared_postings p where p.org_id = e.org_id and p.shared_id = e.id),
      'balanced', e.amount_minor = (select coalesce(sum(s.amount_minor), 0) from b360.shared_shares s where s.org_id = e.org_id and s.shared_id = e.id)) order by e.month, e.id)
    from b360.shared_expenses e where e.org_id = p_org and e.complex_id = p_complex), '[]'::jsonb);
end $$;
grant execute on function b360.reconcile_complex(uuid, text) to authenticated;

-- The book may only post a share that exists, for its own building, once, with the exact amount the server computed.
create function b360.check_shared(p_org uuid, p_building text, p_prev jsonb, p_next jsonb) returns void language plpgsql stable security definer set search_path = '' as $$
declare e record; v_amt bigint; v_seen text[] := '{}'; v_sid text;
begin
  for e in select x as e from jsonb_array_elements(coalesce(p_next -> 'expenses', '[]'::jsonb)) x
           where jsonb_typeof(x -> 'sharedRef') = 'object'
             and not exists (select 1 from jsonb_array_elements(coalesce(p_prev -> 'expenses', '[]'::jsonb)) o where o ->> 'id' = x ->> 'id') loop
    v_sid := e.e #>> '{sharedRef,sharedId}';
    select s.amount_minor into v_amt from b360.shared_shares s where s.org_id = p_org and s.shared_id = v_sid and s.building_id = p_building;
    if v_amt is null then perform b360.fail('SHARED_UNKNOWN', 'expense ' || (e.e ->> 'id') || ' names a shared expense that has no share for this building', '23514'); end if;
    if (e.e ->> 'amountMinor') is distinct from v_amt::text then perform b360.fail('SHARED_AMOUNT', 'expense ' || (e.e ->> 'id') || ' must be exactly the share ' || v_amt || ' the server computed', '23514'); end if;
    if v_sid = any (v_seen) or exists (select 1 from b360.shared_postings p where p.org_id = p_org and p.shared_id = v_sid and p.building_id = p_building) then
      perform b360.fail('SHARED_ALREADY_POSTED', 'this share is already in the ledger', '23514');
    end if;
    v_seen := v_seen || v_sid;
  end loop;
end $$;
revoke execute on function b360.check_shared(uuid, text, jsonb, jsonb) from public, anon, authenticated;

create or replace function b360.check_snapshot(p_org uuid, p_building text, p_prev jsonb, p_next jsonb) returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_bad int;
begin
  perform b360.require_active_org(p_org);
  if p_next is null or jsonb_typeof(p_next) <> 'object' then perform b360.fail('SNAPSHOT_INVALID', 'snapshot must be an object', '22023'); end if;
  if octet_length(p_next::text) > 8 * 1024 * 1024 then perform b360.fail('SNAPSHOT_TOO_LARGE', 'snapshot is larger than 8 MiB', '54000'); end if;
  if p_next ->> 'version' is distinct from '1' then perform b360.fail('SNAPSHOT_INVALID', 'unsupported snapshot version', '22023'); end if;
  if p_next ->> 'orgId' is distinct from p_org::text or p_next ->> 'buildingId' is distinct from p_building then
    perform b360.fail('TENANT_MISMATCH', 'snapshot belongs to another organisation or building');
  end if;
  if jsonb_typeof(p_next -> 'journals') is distinct from 'array' or jsonb_typeof(p_next -> 'audit') is distinct from 'array'
     or jsonb_typeof(p_next -> 'units') is distinct from 'array' then
    perform b360.fail('SNAPSHOT_INVALID', 'journals, audit and units must be arrays', '22023');
  end if;
  select count(*) into v_bad
  from jsonb_array_elements(p_next -> 'journals') j(e)
  where jsonb_typeof(j.e -> 'lines') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(j.e -> 'lines') l(x) where (l.x ->> 'debit') !~ '^[0-9]{1,15}$' or (l.x ->> 'credit') !~ '^[0-9]{1,15}$')
     or (select coalesce(sum(((l.x ->> 'debit'))::numeric), 0) from jsonb_array_elements(j.e -> 'lines') l(x))
        <> (select coalesce(sum(((l.x ->> 'credit'))::numeric), 0) from jsonb_array_elements(j.e -> 'lines') l(x));
  if v_bad > 0 then perform b360.fail('JOURNAL_UNBALANCED', v_bad || ' journal(s) do not balance', '23514'); end if;
  if p_prev is not null then
    perform b360.require_prefix('journals', p_prev -> 'journals', p_next -> 'journals');
    perform b360.require_prefix('audit', p_prev -> 'audit', p_next -> 'audit');
  end if;
  perform b360.check_identity(p_next);
  perform b360.check_financials(p_prev, p_next);
  perform b360.check_shared(p_org, p_building, p_prev, p_next);
  perform b360.check_structure(p_org, p_building, p_prev, p_next);
end $$;
revoke execute on function b360.check_snapshot(uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- commit_book is unchanged except for the last step: shares used by the new version are recorded as posted.
create or replace function b360.commit_book(p_org uuid, p_building text, p_expected integer, p_snapshot jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_latest int;
  v_prev jsonb;
  v_clean jsonb;
  v_hash text;
  v_new int;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not b360.has_role(p_org, p_building, b360.write_roles()) then
    if b360.is_member(p_org) then
      insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, auth.uid(), 'commit.denied', jsonb_build_object('roles', b360.my_roles(p_org, p_building)));
      return jsonb_build_object('denied', true, 'code', 'FORBIDDEN');
    end if;
    perform b360.fail('FORBIDDEN', 'no role that may change this building');
  end if;
  perform 1 from b360.buildings b where b.org_id = p_org and b.id = p_building for update;
  if not found then perform b360.fail('NOT_FOUND', 'unknown building', '02000'); end if;
  select coalesce(max(v.version), 0) into v_latest from b360.book_versions v where v.org_id = p_org and v.building_id = p_building;
  if p_expected is distinct from v_latest then perform b360.fail('VERSION_CONFLICT', 'the building changed: expected ' || coalesce(p_expected::text, 'null') || ', latest ' || v_latest, '40001'); end if;
  select v.snapshot into v_prev from b360.book_versions v where v.org_id = p_org and v.building_id = p_building and v.version = v_latest;
  perform b360.check_snapshot(p_org, p_building, v_prev, p_snapshot);
  v_clean := p_snapshot - 'memberships';
  v_hash := encode(sha256(convert_to(v_clean::text, 'UTF8')), 'hex');
  v_new := v_latest + 1;
  insert into b360.book_versions(org_id, building_id, version, snapshot, sha256, committed_by) values (p_org, p_building, v_new, v_clean, v_hash, auth.uid());
  insert into b360.shared_postings(org_id, shared_id, building_id, expense_id)
    select p_org, x #>> '{sharedRef,sharedId}', p_building, x ->> 'id' from jsonb_array_elements(coalesce(v_clean -> 'expenses', '[]'::jsonb)) x
    where jsonb_typeof(x -> 'sharedRef') = 'object'
    on conflict do nothing;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, auth.uid(), 'commit', jsonb_build_object('version', v_new, 'sha256', v_hash));
  return jsonb_build_object('version', v_new, 'sha256', v_hash);
end $$;
grant execute on function b360.commit_book(uuid, text, integer, jsonb) to authenticated;

revoke execute on all functions in schema b360 from public, anon;
grant execute on function b360.platform_list_orgs(), b360.platform_create_org(text, text), b360.platform_set_org_status(uuid, text, text), b360.platform_log_list(),
  b360.list_company(uuid), b360.create_complex(uuid, text, text, jsonb), b360.record_shared_expense(uuid, text, text, text, bigint, text),
  b360.my_open_shares(uuid, text), b360.reconcile_complex(uuid, text) to authenticated;
