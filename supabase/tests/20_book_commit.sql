\set ON_ERROR_STOP on
\set QUIET on
-- Needs the data created by 10_rls_and_rpc.sql, so this file creates its own.
insert into auth.users(id, email) values
  ('b0000000-0000-0000-0000-000000000001', 'adm@example.invalid'), ('b0000000-0000-0000-0000-000000000002', 'mgr@example.invalid'),
  ('b0000000-0000-0000-0000-000000000003', 'trs@example.invalid'), ('b0000000-0000-0000-0000-000000000004', 'aud@example.invalid'),
  ('b0000000-0000-0000-0000-000000000005', 'own@example.invalid'), ('b0000000-0000-0000-0000-000000000006', 'con@example.invalid'),
  ('b0000000-0000-0000-0000-000000000007', 'vot@example.invalid'), ('b0000000-0000-0000-0000-000000000008', 'other@example.invalid'),
  ('b0000000-0000-0000-0000-000000000009', 'dep@example.invalid');
select b360.bootstrap_org('Org A (synthetic)', 'b0000000-0000-0000-0000-000000000001') as oa \gset
select b360.bootstrap_org('Org B (synthetic)', 'b0000000-0000-0000-0000-000000000008') as ob \gset
insert into b360.buildings(org_id, id, name, address) values (:'oa', 'ba', 'A', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb), (:'ob', 'bb', 'B', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb);
insert into b360.memberships(org_id, building_id, user_id, role, unit) values
  (:'oa', 'ba', 'b0000000-0000-0000-0000-000000000002', 'manager', null),
  (:'oa', 'ba', 'b0000000-0000-0000-0000-000000000003', 'treasurer', null),
  (:'oa', 'ba', 'b0000000-0000-0000-0000-000000000004', 'auditor', null),
  (:'oa', 'ba', 'b0000000-0000-0000-0000-000000000005', 'owner', 'U1'),
  (:'oa', 'ba', 'b0000000-0000-0000-0000-000000000006', 'contractor', null),
  (:'oa', 'ba', 'b0000000-0000-0000-0000-000000000007', 'committee_voter', null),
  (:'oa', 'ba', 'b0000000-0000-0000-0000-000000000009', 'deputy', null),
  (:'ob', 'bb', 'b0000000-0000-0000-0000-000000000008', 'manager', null);
select set_config('t.oa', :'oa', false), set_config('t.ob', :'ob', false) \gset

do $$ declare oa uuid := current_setting('t.oa')::uuid; ob uuid := current_setting('t.ob')::uuid; r jsonb; s0 jsonb; s1 jsonb; s2 jsonb; begin
  s0 := t.snap(oa, 'ba');
  -- Commit rights
  perform t.login('b0000000-0000-0000-0000-000000000002');
  r := b360.commit_book(oa, 'ba', 0, s0);
  perform t.eq((r ->> 'version')::int, 1, 'manager commits version 1');
  perform t.ok(length(r ->> 'sha256') = 64, 'commit returns a sha-256 of the stored snapshot');
  -- Read rights
  r := b360.load_book(oa, 'ba');
  perform t.eq((r ->> 'version')::int, 1, 'manager loads version 1');
  perform t.ok(jsonb_array_length(r -> 'memberships') >= 3, 'load injects the server memberships');
  perform t.ok(exists (select 1 from jsonb_array_elements(r -> 'memberships') x where x ->> 'role' = 'manager' and x ->> 'userId' = 'b0000000-0000-0000-0000-000000000002'), 'the manager membership comes from the server');
  -- A client cannot grant itself a role by putting one in the snapshot
  s1 := t.snap(oa, 'ba') || jsonb_build_object('memberships', jsonb_build_array(jsonb_build_object('id','x','userId','b0000000-0000-0000-0000-000000000005','orgId',oa::text,'buildingId','ba','role','manager','validFrom','2020-01-01')));
  r := b360.commit_book(oa, 'ba', 1, s1);
  perform t.logout();
  perform t.ok(not exists (select 1 from b360.book_versions v where v.org_id = oa and v.version = 2 and v.snapshot ? 'memberships'), 'memberships sent by a client are stripped before storing');
  perform t.login('b0000000-0000-0000-0000-000000000002');
  r := b360.load_book(oa, 'ba');
  perform t.ok(not exists (select 1 from jsonb_array_elements(r -> 'memberships') x where x ->> 'userId' = 'b0000000-0000-0000-0000-000000000005' and x ->> 'role' = 'manager'), 'a client-supplied role never appears in the loaded memberships');
  -- Every allowed role
  perform t.login('b0000000-0000-0000-0000-000000000003'); perform b360.commit_book(oa, 'ba', 2, t.snap(oa, 'ba')); perform t.ok(true, 'treasurer may commit');
  perform t.login('b0000000-0000-0000-0000-000000000009'); perform b360.commit_book(oa, 'ba', 3, t.snap(oa, 'ba')); perform t.ok(true, 'deputy may commit');
  perform t.login('b0000000-0000-0000-0000-000000000001'); perform b360.commit_book(oa, 'ba', 4, t.snap(oa, 'ba')); perform t.ok(true, 'org admin may commit');
  perform t.login('b0000000-0000-0000-0000-000000000004'); perform b360.load_book(oa, 'ba'); perform t.ok(true, 'auditor may read');
  perform t.ok((b360.commit_book(oa, 'ba', 5, t.snap(oa, 'ba')) ->> 'denied')::boolean, 'auditor may not commit (a denied result, audited)');
  -- Roles that must never reach the full ledger
  perform t.login('b0000000-0000-0000-0000-000000000005');
  perform t.throws('select b360.load_book(current_setting(''t.oa'')::uuid, ''ba'')', 'FORBIDDEN', 'owner cannot load the full ledger');
  perform t.ok((b360.commit_book(oa, 'ba', 5, t.snap(oa, 'ba')) ->> 'denied')::boolean, 'owner cannot commit (a denied result, audited)');
  perform t.login('b0000000-0000-0000-0000-000000000006');
  perform t.throws('select b360.load_book(current_setting(''t.oa'')::uuid, ''ba'')', 'FORBIDDEN', 'contractor cannot load the full ledger');
  perform t.login('b0000000-0000-0000-0000-000000000007');
  perform t.throws('select b360.load_book(current_setting(''t.oa'')::uuid, ''ba'')', 'FORBIDDEN', 'committee voter cannot load the full ledger');
  -- Tenant isolation through the RPC
  perform t.login('b0000000-0000-0000-0000-000000000008');
  perform t.throws('select b360.load_book(current_setting(''t.oa'')::uuid, ''ba'')', 'FORBIDDEN', 'a manager of another organisation cannot load this book');
  perform t.throws('select b360.commit_book(current_setting(''t.oa'')::uuid, ''ba'', 5, t.snap(current_setting(''t.oa'')::uuid, ''ba''))', 'FORBIDDEN', 'a manager of another organisation cannot commit to this book');
  perform t.throws('select b360.commit_book(current_setting(''t.ob'')::uuid, ''bb'', 0, t.snap(current_setting(''t.oa'')::uuid, ''ba''))', 'TENANT_MISMATCH', 'a snapshot of another tenant cannot be stored in my building');
  perform t.throws('select b360.commit_book(current_setting(''t.ob'')::uuid, ''ba'', 0, t.snap(current_setting(''t.ob'')::uuid, ''ba''))', 'NOT_FOUND', 'a building id of another organisation is not accepted');
  -- Two-step sign-in required
  perform t.login('b0000000-0000-0000-0000-000000000002', 'aal1');
  perform t.throws('select b360.load_book(current_setting(''t.oa'')::uuid, ''ba'')', 'MFA_REQUIRED', 'load needs the second sign-in step');
  perform t.throws('select b360.commit_book(current_setting(''t.oa'')::uuid, ''ba'', 5, t.snap(current_setting(''t.oa'')::uuid, ''ba''))', 'MFA_REQUIRED', 'commit needs the second sign-in step');
  perform t.logout();
end $$;

-- Ledger invariants
do $$ declare oa uuid := current_setting('t.oa')::uuid; v int; bad jsonb; begin
  perform t.login('b0000000-0000-0000-0000-000000000002');
  v := (b360.load_book(oa, 'ba') ->> 'version')::int;
  perform b360.commit_book(oa, 'ba', v, t.snap(oa, 'ba', jsonb_build_array(t.jr(1)))); v := v + 1;
  perform t.ok(true, 'a balanced journal is accepted');
  -- unbalanced
  bad := jsonb_set(t.jr(2), '{lines,0,debit}', '999');
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, t.snap(%L::uuid, ''ba'', %L::jsonb))', oa, v, oa, jsonb_build_array(t.jr(1), bad)), 'UNBALANCED', 'an unbalanced journal is refused');
  -- rewrite of history
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, t.snap(%L::uuid, ''ba'', %L::jsonb))', oa, v, oa, jsonb_build_array(t.jr(1, 2000))), 'HISTORY_REWRITTEN', 'changing an existing journal is refused');
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, t.snap(%L::uuid, ''ba'', ''[]''::jsonb))', oa, v, oa), 'HISTORY_REWRITTEN', 'removing a journal is refused');
  perform b360.commit_book(oa, 'ba', v, t.snap(oa, 'ba', jsonb_build_array(t.jr(1), t.jr(2)))); v := v + 1;
  perform t.ok(true, 'appending a journal is accepted');
  -- audit trail append only
  perform b360.commit_book(oa, 'ba', v, t.snap(oa, 'ba', jsonb_build_array(t.jr(1), t.jr(2)), '[{"seq":1,"action":"x"}]')); v := v + 1;
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, t.snap(%L::uuid, ''ba'', %L::jsonb, ''[{"seq":1,"action":"changed"}]''::jsonb))', oa, v, oa, jsonb_build_array(t.jr(1), t.jr(2))), 'HISTORY_REWRITTEN', 'rewriting the audit trail is refused');
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, t.snap(%L::uuid, ''ba'', %L::jsonb, ''[]''::jsonb))', oa, v, oa, jsonb_build_array(t.jr(1), t.jr(2))), 'HISTORY_REWRITTEN', 'truncating the audit trail is refused');
  -- shape
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, ''[]''::jsonb)', oa, v), 'SNAPSHOT_INVALID', 'a snapshot that is not an object is refused');
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, ''{"version":2}''::jsonb)', oa, v), 'SNAPSHOT_INVALID', 'an unknown snapshot version is refused');
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, %L::jsonb)', oa, v, (t.snap(oa, 'ba') || jsonb_build_object('pad', repeat('x', 9000000)))::text), 'TOO_LARGE', 'a snapshot above 8 MiB is refused');
  -- optimistic concurrency
  perform t.throws(format('select b360.commit_book(%L::uuid, ''ba'', %s, t.snap(%L::uuid, ''ba'', %L::jsonb, ''[{"seq":1,"action":"x"}]''::jsonb))', oa, v - 1, oa, jsonb_build_array(t.jr(1), t.jr(2))), 'VERSION_CONFLICT', 'a stale version is refused (second device wrote first)');
  -- the loaded version equals the stored one
  perform t.eq((b360.load_book(oa, 'ba') ->> 'version')::int, v, 'load returns the newest version');
  perform t.eq((b360.load_book(oa, 'ba', 1) ->> 'version')::int, 1, 'an older version can be loaded for audit');
  perform t.ok((select count(*) from jsonb_array_elements(b360.list_versions(oa, 'ba'))) = v, 'list_versions lists every version');
  perform t.eq((b360.book_head(oa, 'ba') ->> 'version')::int, v, 'book_head reports the newest version without the snapshot');
  perform t.logout();
  perform t.login('b0000000-0000-0000-0000-000000000008');
  perform t.throws(format('select b360.book_head(%L::uuid, ''ba'')', oa), 'FORBIDDEN', 'book_head is tenant isolated');
  perform t.login('b0000000-0000-0000-0000-000000000002');
  perform t.logout();
end $$;

-- Stored data is append only, even for the table owner path used by the RPCs
do $$ declare oa uuid := current_setting('t.oa')::uuid; begin
  perform t.throws('update b360.book_versions set sha256 = ''x''', 'append-only', 'book versions cannot be updated');
  perform t.throws('delete from b360.book_versions', 'append-only', 'book versions cannot be deleted');
  perform t.throws('truncate b360.book_versions', 'append-only', 'book versions cannot be truncated');
  perform t.throws('update b360.server_audit set action = ''x''', 'append-only', 'server audit cannot be updated');
  perform t.throws('delete from b360.server_audit', 'append-only', 'server audit cannot be deleted');
  perform t.ok(exists (select 1 from b360.server_audit where action = 'commit'), 'commits are audited on the server');
  perform t.ok(exists (select 1 from b360.server_audit where action = 'commit.denied'), 'denied attempts are audited on the server');
end $$;

-- Administration
do $$ declare oa uuid := current_setting('t.oa')::uuid; ob uuid := current_setting('t.ob')::uuid; mid uuid; vv int; begin
  vv := (select max(version) from b360.book_versions where org_id = oa);
  perform t.login('b0000000-0000-0000-0000-000000000002');
  perform t.throws(format('select b360.grant_membership(%L::uuid, ''ba'', ''b0000000-0000-0000-0000-000000000005'', ''manager'')', oa), 'FORBIDDEN', 'a manager cannot grant roles');
  perform t.login('b0000000-0000-0000-0000-000000000001', 'aal1');
  perform t.throws(format('select b360.grant_membership(%L::uuid, ''ba'', ''b0000000-0000-0000-0000-000000000005'', ''manager'')', oa), 'two-step', 'an org admin needs the second step to grant roles');
  perform t.login('b0000000-0000-0000-0000-000000000001');
  perform t.throws(format('select b360.grant_membership(%L::uuid, ''ba'', ''b0000000-0000-0000-0000-000000000005'', ''platform_ops'')', oa), 'FORBIDDEN', 'platform_ops cannot be granted through the API');
  perform t.throws(format('select b360.grant_membership(%L::uuid, ''ba'', ''ffffffff-0000-0000-0000-000000000000'', ''manager'')', oa), 'unknown user', 'a membership needs an existing user');
  perform t.throws(format('select b360.grant_membership(%L::uuid, ''bb'', ''b0000000-0000-0000-0000-000000000005'', ''manager'')', oa), 'NOT_FOUND', 'a building of another organisation is refused');
  mid := b360.grant_membership(oa, 'ba', 'b0000000-0000-0000-0000-000000000005', 'treasurer');
  perform t.ok(mid is not null, 'org admin grants a role');
  perform t.login('b0000000-0000-0000-0000-000000000005');
  perform b360.commit_book(oa, 'ba', vv, t.snap(oa, 'ba', jsonb_build_array(t.jr(1), t.jr(2)), '[{"seq":1,"action":"x"}]'));
  perform t.ok(true, 'the new role takes effect at once');
  perform t.login('b0000000-0000-0000-0000-000000000001');
  perform b360.revoke_membership(oa, mid);
  perform t.login('b0000000-0000-0000-0000-000000000005');
  perform t.throws(format('select b360.load_book(%L::uuid, ''ba'')', oa), 'FORBIDDEN', 'a revoked role stops working at once');
  perform t.login('b0000000-0000-0000-0000-000000000001');
  perform t.throws(format('select b360.revoke_membership(%L::uuid, (select id from b360.memberships where org_id = %L::uuid and role = ''org_admin''))', oa, oa), 'LAST_ADMIN', 'the last organisation admin cannot be removed');
  perform t.login('b0000000-0000-0000-0000-000000000008');
  perform t.throws(format('select b360.revoke_membership(%L::uuid, %L::uuid)', oa, mid), 'FORBIDDEN', 'an admin of another organisation cannot revoke here');
  perform t.logout();
  perform t.ok(exists (select 1 from b360.server_audit where action = 'membership.grant') and exists (select 1 from b360.server_audit where action = 'membership.revoke'), 'role changes are audited on the server');
end $$;
select 'DONE';
