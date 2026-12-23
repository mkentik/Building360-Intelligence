-- Synthetic users and organisations. All ids are fixed so the checks are readable.
\set ON_ERROR_STOP on
\set QUIET on
insert into auth.users(id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'admin1@example.invalid'),
  ('a0000000-0000-0000-0000-000000000002', 'manager1@example.invalid'),
  ('a0000000-0000-0000-0000-000000000003', 'treasurer1@example.invalid'),
  ('a0000000-0000-0000-0000-000000000004', 'auditor1@example.invalid'),
  ('a0000000-0000-0000-0000-000000000005', 'owner1@example.invalid'),
  ('a0000000-0000-0000-0000-000000000006', 'contractor1@example.invalid'),
  ('a0000000-0000-0000-0000-000000000007', 'admin2@example.invalid'),
  ('a0000000-0000-0000-0000-000000000008', 'manager2@example.invalid'),
  ('a0000000-0000-0000-0000-000000000009', 'nobody@example.invalid'),
  ('a0000000-0000-0000-0000-00000000000a', 'expired@example.invalid'),
  ('a0000000-0000-0000-0000-00000000000b', 'future@example.invalid'),
  ('a0000000-0000-0000-0000-00000000000c', 'deputy1@example.invalid'),
  ('a0000000-0000-0000-0000-00000000000d', 'voter1@example.invalid');
select b360.bootstrap_org('Org One (synthetic)', 'a0000000-0000-0000-0000-000000000001') as org1 \gset
select b360.bootstrap_org('Org Two (synthetic)', 'a0000000-0000-0000-0000-000000000007') as org2 \gset
insert into b360.buildings(org_id, id, name, address) values (:'org1', 'b1', 'Building One', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb), (:'org1', 'b2', 'Building Two', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb), (:'org2', 'b9', 'Building Nine', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb);
insert into b360.memberships(org_id, building_id, user_id, role, unit, valid_from, valid_to) values
  (:'org1', 'b1', 'a0000000-0000-0000-0000-000000000002', 'manager', null, current_date - 30, null),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-000000000003', 'treasurer', null, current_date - 30, null),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-000000000004', 'auditor', null, current_date - 30, null),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-000000000005', 'owner', 'U5', current_date - 30, null),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-000000000006', 'contractor', null, current_date - 30, null),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-00000000000a', 'manager', null, current_date - 60, current_date - 1),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-00000000000b', 'manager', null, current_date + 10, null),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-00000000000c', 'deputy', null, current_date - 30, null),
  (:'org1', 'b1', 'a0000000-0000-0000-0000-00000000000d', 'committee_voter', null, current_date - 30, null),
  (:'org2', 'b9', 'a0000000-0000-0000-0000-000000000008', 'manager', null, current_date - 30, null);
select set_config('t.org1', :'org1', false), set_config('t.org2', :'org2', false);

-- 1. Structure: every table has RLS enabled and forced, every definer function pins search_path, anon has nothing.
do $$ begin
  perform t.ok(not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'b360' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)), 'every b360 table has row level security enabled and forced');
  perform t.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'b360' and (p.prosecdef or p.proname in ('fail','refuse_change','require_prefix')) and not coalesce(array_to_string(p.proconfig, ',') like '%search_path=""%', false)), 'every security definer function pins an empty search_path');
  perform t.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'b360' and has_function_privilege('anon', p.oid, 'execute')), 'anon may execute no b360 function');
  perform t.ok(not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'b360' and c.relkind = 'r' and (has_table_privilege('anon', c.oid, 'select,insert,update,delete') )), 'anon has no table privilege');
  perform t.ok(not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'b360' and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'insert,update,delete,truncate')), 'signed-in users have no write privilege on any table');
  perform t.ok(not has_table_privilege('authenticated', 'b360.book_versions', 'select'), 'signed-in users cannot read the version store directly');
  perform t.ok(not has_function_privilege('authenticated', 'b360.bootstrap_org(text, uuid)', 'execute'), 'signed-in users cannot create organisations');
  perform t.ok(not has_function_privilege('authenticated', 'b360.check_snapshot(uuid, text, jsonb, jsonb)', 'execute'), 'internal checks are not callable by clients');
end $$;

-- 2. No session, or the anon role: fail closed.
do $$ begin
  perform t.anon();
  perform t.throws('select * from b360.orgs', 'permission denied', 'anon cannot read orgs');
  perform t.throws('select b360.my_access()', 'permission denied', 'anon cannot call my_access');
  perform t.throws('select b360.load_book(current_setting(''t.org1'')::uuid, ''b1'')', 'permission denied', 'anon cannot load a book');
  perform t.throws('select b360.commit_book(current_setting(''t.org1'')::uuid, ''b1'', 0, ''{}''::jsonb)', 'permission denied', 'anon cannot commit a book');
  perform t.logout();
  -- signed-in role but a token without a user
  set local role authenticated;
  perform set_config('request.jwt.claims', '{"role":"authenticated","aal":"aal2"}', true);
  perform t.throws('select b360.my_access()', 'NOT_AUTHENTICATED', 'a token without a subject is refused by my_access');
  perform t.throws('select b360.load_book(current_setting(''t.org1'')::uuid, ''b1'')', 'NOT_AUTHENTICATED', 'a token without a subject is refused by load_book');
  perform t.eq((select count(*) from b360.orgs), 0::bigint, 'a token without a subject sees no organisation');
  perform t.logout();
end $$;

-- 3. Tenant isolation on the tables.
do $$ declare o1 uuid := current_setting('t.org1')::uuid; o2 uuid := current_setting('t.org2')::uuid; begin
  perform t.login('a0000000-0000-0000-0000-000000000002');                       -- manager of org 1, building b1
  perform t.eq((select count(*) from b360.orgs), 1::bigint, 'manager sees exactly one organisation');
  perform t.eq((select count(*) from b360.orgs where id = o2), 0::bigint, 'manager cannot see the other organisation');
  perform t.eq((select string_agg(id, ',' order by id) from b360.buildings), 'b1', 'manager sees only the building they hold a role in');
  perform t.eq((select count(*) from b360.memberships), 1::bigint, 'manager sees only their own membership row');
  perform t.eq((select count(*) from b360.server_audit), 0::bigint, 'manager cannot read the server audit');
  perform t.throws('select * from b360.book_versions', 'permission denied', 'manager cannot read book versions directly');
  perform t.throws('insert into b360.memberships(org_id, building_id, user_id, role) values (current_setting(''t.org1'')::uuid, ''b1'', ''a0000000-0000-0000-0000-000000000002'', ''deputy'')', 'permission denied', 'manager cannot insert a membership directly');
  perform t.throws('update b360.memberships set role = ''manager''', 'permission denied', 'nobody can update memberships directly');
  perform t.throws('delete from b360.orgs', 'permission denied', 'nobody can delete organisations directly');
  perform t.login('a0000000-0000-0000-0000-000000000001');                       -- admin of org 1
  perform t.eq((select count(*) from b360.orgs), 1::bigint, 'org admin sees only their organisation');
  perform t.eq((select string_agg(id, ',' order by id) from b360.buildings), 'b1,b2', 'org admin sees the buildings of their own organisation only');
  perform t.ok((select count(*) from b360.memberships) >= 9, 'org admin sees the memberships of their organisation');
  perform t.eq((select count(*) from b360.memberships where org_id = o2), 0::bigint, 'org admin cannot see memberships of another organisation');
  perform t.login('a0000000-0000-0000-0000-000000000001', 'aal1');               -- same admin without the second step
  perform t.eq((select count(*) from b360.memberships where user_id <> 'a0000000-0000-0000-0000-000000000001'), 0::bigint, 'org admin without the second step sees no foreign membership');
  perform t.login('a0000000-0000-0000-0000-000000000009');                       -- no membership at all
  perform t.eq((select count(*) from b360.orgs) + (select count(*) from b360.buildings) + (select count(*) from b360.memberships), 0::bigint, 'a user with no membership sees nothing');
  perform t.logout();
end $$;
