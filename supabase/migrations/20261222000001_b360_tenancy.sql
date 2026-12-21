-- Building360 Intelligence V4.0 RC3. Tenancy, memberships, append-only version store, audit.
-- Every table is in schema b360, has row level security enabled and grants nothing to anon.
-- No real data. Run order: this file, then 20261222000002_b360_book_rpc.sql, then 20261222000003_b360_admin_rpc.sql.
-- Requires Supabase Auth (auth.users, auth.uid(), auth.jwt()). The JWT claim "aal" is "aal2" after a verified TOTP factor.

create schema if not exists b360;
revoke all on schema b360 from public;
grant usage on schema b360 to authenticated;

-- Every function in b360 is closed by default. Each one that clients may call is granted explicitly below.
-- (A schema-scoped default cannot remove PostgreSQL's built-in PUBLIC execute grant; each migration ends with an explicit revoke instead.)
alter default privileges in schema b360 revoke all on tables from public;

create table b360.orgs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 200),
  created_at timestamptz not null default now()
);

create table b360.buildings (
  org_id     uuid not null references b360.orgs(id) on delete restrict,
  id         text not null check (id ~ '^[A-Za-z0-9._-]{1,64}$'), -- the buildingId inside the book snapshot
  name       text not null check (char_length(name) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (org_id, id)
);

-- One row per (user, role, scope). building_id null means organisation wide and is allowed for org_admin only.
-- platform_ops is deliberately absent: platform operators have no tenant data access through the API.
create table b360.memberships (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references b360.orgs(id) on delete restrict,
  building_id text,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null check (role in ('org_admin','manager','deputy','treasurer','auditor','owner','tenant','contractor','committee_voter')),
  unit        text check (unit is null or char_length(unit) between 1 and 64),
  valid_from  date not null default current_date,
  valid_to    date,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz,                                       -- set by revoke_membership: the row stays for the audit trail
  foreign key (org_id, building_id) references b360.buildings(org_id, id) on delete restrict,
  check (valid_to is null or valid_to > valid_from),
  check ((role = 'org_admin') = (building_id is null)),         -- org_admin is organisation wide, every other role is per building
  check ((role in ('owner','tenant')) = (unit is not null))      -- residents are tied to one unit
);
create unique index memberships_no_duplicates on b360.memberships (org_id, coalesce(building_id, ''), user_id, role, coalesce(unit, ''), valid_from);
create index memberships_user on b360.memberships (user_id);

-- Append-only history of the building book. A version is never changed or deleted.
-- The snapshot never contains memberships: the server table above is the only source of roles.
create table b360.book_versions (
  org_id       uuid not null,
  building_id  text not null,
  version      integer not null check (version >= 1),
  snapshot     jsonb not null,
  sha256       text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  committed_by uuid not null,
  committed_at timestamptz not null default now(),
  primary key (org_id, building_id, version),
  foreign key (org_id, building_id) references b360.buildings(org_id, id) on delete restrict,
  check (jsonb_typeof(snapshot) = 'object' and not (snapshot ? 'memberships'))
);

create table b360.server_audit (
  id          bigint generated always as identity primary key,
  org_id      uuid not null,
  building_id text,
  actor       uuid,
  action      text not null,
  detail      jsonb not null default '{}'::jsonb,
  at          timestamptz not null default now()
);
create index server_audit_org on b360.server_audit (org_id, at desc);

-- Immutability: the version store and the audit table refuse UPDATE, DELETE and TRUNCATE for every role.
create function b360.refuse_change() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'b360: % is append-only', tg_table_name using errcode = '42501';
end $$;
create trigger book_versions_append_only before update or delete on b360.book_versions for each row execute function b360.refuse_change();
create trigger book_versions_no_truncate before truncate on b360.book_versions for each statement execute function b360.refuse_change();
create trigger server_audit_append_only before update or delete on b360.server_audit for each row execute function b360.refuse_change();
create trigger server_audit_no_truncate before truncate on b360.server_audit for each statement execute function b360.refuse_change();

-- ---------------------------------------------------------------------------------------------------------------
-- Helpers used by policies and functions. They answer only about the caller (auth.uid()).
-- ---------------------------------------------------------------------------------------------------------------
create function b360.is_aal2() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
$$;

-- Roles of the caller in a building today. An organisation wide org_admin row counts for every building of the organisation.
create function b360.my_roles(p_org uuid, p_building text) returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct m.role), '{}'::text[])
  from b360.memberships m
  where m.user_id = auth.uid()
    and m.org_id = p_org
    and (m.building_id is null or m.building_id = p_building)
    and m.revoked_at is null
    and m.valid_from <= current_date
    and (m.valid_to is null or m.valid_to > current_date)
$$;

-- The caller holds one of the listed roles in the building and has passed the second authentication step.
create function b360.has_role(p_org uuid, p_building text, p_roles text[]) returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and b360.is_aal2() and b360.my_roles(p_org, p_building) && p_roles
$$;

create function b360.is_org_admin(p_org uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and b360.is_aal2() and exists (
    select 1 from b360.memberships m
    where m.user_id = auth.uid() and m.org_id = p_org and m.role = 'org_admin' and m.building_id is null
      and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date))
$$;

-- Any active membership in the organisation (used to let a member see the organisation name).
create function b360.is_member(p_org uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from b360.memberships m
    where m.user_id = auth.uid() and m.org_id = p_org
      and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date))
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Row level security: enabled everywhere, forced for table owners, deny by default.
-- ---------------------------------------------------------------------------------------------------------------
alter table b360.orgs          enable row level security;
alter table b360.buildings     enable row level security;
alter table b360.memberships   enable row level security;
alter table b360.book_versions enable row level security;
alter table b360.server_audit  enable row level security;
alter table b360.orgs          force row level security;
alter table b360.buildings     force row level security;
alter table b360.memberships   force row level security;
alter table b360.book_versions force row level security;
alter table b360.server_audit  force row level security;

-- Read only. There is no INSERT, UPDATE or DELETE policy: all changes go through the reviewed functions.
create policy orgs_read on b360.orgs for select to authenticated using (b360.is_member(id));
create policy buildings_read on b360.buildings for select to authenticated using (cardinality(b360.my_roles(org_id, id)) > 0);
create policy memberships_read_own on b360.memberships for select to authenticated using (user_id = auth.uid());
create policy memberships_read_admin on b360.memberships for select to authenticated using (b360.is_org_admin(org_id));
create policy server_audit_read on b360.server_audit for select to authenticated
  using (b360.is_org_admin(org_id) or (building_id is not null and b360.has_role(org_id, building_id, array['auditor'])));
-- book_versions: no policy at all. Direct reads are denied. The functions in the next migration are the only door.

-- Table privileges: nothing for anon, read only for signed-in users on the tables that have a policy.
revoke all on all tables in schema b360 from public, anon, authenticated;
grant select on b360.orgs, b360.buildings, b360.memberships, b360.server_audit to authenticated;

grant execute on function b360.is_aal2() to authenticated;
grant execute on function b360.my_roles(uuid, text) to authenticated;
grant execute on function b360.has_role(uuid, text, text[]) to authenticated;
grant execute on function b360.is_org_admin(uuid) to authenticated;
grant execute on function b360.is_member(uuid) to authenticated;

-- Functions are executable by PUBLIC unless revoked. Close them again; the grants above re-open only what clients need.
revoke execute on all functions in schema b360 from public, anon;
