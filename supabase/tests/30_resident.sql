\set ON_ERROR_STOP on
\set QUIET on
insert into auth.users(id, email) values
  ('c0000000-0000-0000-0000-000000000001', 'adm@example.invalid'), ('c0000000-0000-0000-0000-000000000002', 'mgr@example.invalid'),
  ('c0000000-0000-0000-0000-000000000003', 'own1@example.invalid'), ('c0000000-0000-0000-0000-000000000004', 'own2@example.invalid'),
  ('c0000000-0000-0000-0000-000000000005', 'ten1@example.invalid'), ('c0000000-0000-0000-0000-000000000006', 'aud@example.invalid'),
  ('c0000000-0000-0000-0000-000000000007', 'con@example.invalid'), ('c0000000-0000-0000-0000-000000000008', 'other@example.invalid');
select b360.bootstrap_org('Org R (synthetic)', 'c0000000-0000-0000-0000-000000000001') as o \gset
select b360.bootstrap_org('Org S (synthetic)', 'c0000000-0000-0000-0000-000000000008') as o2 \gset
insert into b360.buildings(org_id, id, name, address) values (:'o', 'br', 'R', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb), (:'o2', 'bs', 'S', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb);
insert into b360.memberships(org_id, building_id, user_id, role, unit) values
  (:'o', 'br', 'c0000000-0000-0000-0000-000000000002', 'manager', null),
  (:'o', 'br', 'c0000000-0000-0000-0000-000000000003', 'owner', 'U1'),
  (:'o', 'br', 'c0000000-0000-0000-0000-000000000004', 'owner', 'U2'),
  (:'o', 'br', 'c0000000-0000-0000-0000-000000000005', 'tenant', 'U1'),
  (:'o', 'br', 'c0000000-0000-0000-0000-000000000006', 'auditor', null),
  (:'o', 'br', 'c0000000-0000-0000-0000-000000000007', 'contractor', null),
  (:'o2', 'bs', 'c0000000-0000-0000-0000-000000000008', 'manager', null);
select set_config('t.o', :'o', false), set_config('t.o2', :'o2', false) \gset

do $$ declare o uuid := current_setting('t.o')::uuid; o2 uuid := current_setting('t.o2')::uuid; r jsonb; begin
  -- management writes
  perform t.login('c0000000-0000-0000-0000-000000000002');
  perform b360.post_message(o, 'br', null, 'Water will be off on Monday (synthetic)');
  perform b360.post_message(o, 'br', 'U1', 'Your statement is ready (synthetic)');
  perform b360.post_message(o, 'br', 'U2', 'Private note for unit U2 (synthetic)');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', ''U9'', ''x'')', o), 'unknown unit', 'a message to an unknown unit is refused');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', null, '''')', o), 'BAD_INPUT', 'an empty message is refused');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', null, %L)', o, repeat('x', 4001)), 'BAD_INPUT', 'a message above 4000 characters is refused');
  perform t.eq(jsonb_array_length(b360.list_messages(o, 'br')), 3, 'management reads every message of the building');
  -- resident of U1
  perform t.login('c0000000-0000-0000-0000-000000000003');
  r := b360.list_messages(o, 'br');
  perform t.eq(jsonb_array_length(r), 2, 'a resident reads the announcement and their own unit thread');
  perform t.ok(not exists (select 1 from jsonb_array_elements(r) x where x ->> 'body' like '%U2%'), 'a resident never reads another unit''s thread');
  perform b360.post_message(o, 'br', 'U1', 'Thank you (synthetic)');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', ''U2'', ''hello'')', o), 'FORBIDDEN', 'a resident cannot write to another unit''s thread');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', null, ''to everyone'')', o), 'FORBIDDEN', 'a resident cannot post an announcement');
  -- tenant of U1 shares the thread with the owner of U1
  perform t.login('c0000000-0000-0000-0000-000000000005');
  perform t.eq(jsonb_array_length(b360.list_messages(o, 'br')), 3, 'the tenant of the same unit sees the same thread');
  -- resident of U2
  perform t.login('c0000000-0000-0000-0000-000000000004');
  r := b360.list_messages(o, 'br');
  perform t.ok(not exists (select 1 from jsonb_array_elements(r) x where x ->> 'body' like '%Thank you%' or x ->> 'body' like '%statement is ready%'), 'U2 does not read the U1 thread');
  -- contractor and outsiders
  perform t.login('c0000000-0000-0000-0000-000000000007');
  perform t.throws(format('select b360.list_messages(%L::uuid, ''br'')', o), 'FORBIDDEN', 'a contractor reads no messages');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', null, ''x'')', o), 'FORBIDDEN', 'a contractor posts no messages');
  perform t.login('c0000000-0000-0000-0000-000000000008');
  perform t.throws(format('select b360.list_messages(%L::uuid, ''br'')', o), 'FORBIDDEN', 'another organisation reads no messages');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', null, ''x'')', o), 'FORBIDDEN', 'another organisation posts no messages');
  -- auditor reads, never writes
  perform t.login('c0000000-0000-0000-0000-000000000006');
  perform t.eq(jsonb_array_length(b360.list_messages(o, 'br')), 4, 'an auditor reads everything');
  perform t.throws(format('select b360.post_message(%L::uuid, ''br'', null, ''x'')', o), 'FORBIDDEN', 'an auditor does not post');
  -- second step
  perform t.login('c0000000-0000-0000-0000-000000000003', 'aal1');
  perform t.throws(format('select b360.list_messages(%L::uuid, ''br'')', o), 'MFA_REQUIRED', 'messages need the second step');
  -- incremental reading
  perform t.login('c0000000-0000-0000-0000-000000000002');
  perform t.eq(jsonb_array_length(b360.list_messages(o, 'br', (select max((x ->> 'id')::bigint) from jsonb_array_elements(b360.list_messages(o, 'br')) x))), 0, 'reading after the newest id returns nothing');
  perform t.logout();
  -- direct table access
  perform t.login('c0000000-0000-0000-0000-000000000003');
  perform t.throws('select * from b360.messages', 'permission denied', 'residents cannot read the message table directly');
  perform t.throws('select * from b360.statements', 'permission denied', 'residents cannot read the statement table directly');
  perform t.logout();
  perform t.throws('update b360.messages set body = ''x''', 'append-only', 'messages cannot be edited');
  perform t.throws('delete from b360.messages', 'append-only', 'messages cannot be deleted');
end $$;

do $$ declare o uuid := current_setting('t.o')::uuid; r jsonb; begin
  perform t.login('c0000000-0000-0000-0000-000000000002');
  perform b360.publish_statement(o, 'br', 'U1', '2027-01', '{"dueMinor": 2500, "paidMinor": 0}');
  perform b360.publish_statement(o, 'br', 'U1', '2027-01', '{"dueMinor": 2500, "paidMinor": 1000}');
  perform b360.publish_statement(o, 'br', 'U2', '2027-01', '{"dueMinor": 9900, "paidMinor": 0}');
  perform t.throws(format('select b360.publish_statement(%L::uuid, ''br'', ''U1'', ''2027-13'', ''{}'')', o), 'BAD_INPUT', 'a bad period is refused');
  perform t.throws(format('select b360.publish_statement(%L::uuid, ''br'', ''U1'', ''2027-01'', ''[]'')', o), 'BAD_INPUT', 'a statement must be an object');
  perform t.throws(format('select b360.publish_statement(%L::uuid, ''br'', ''U7'', ''2027-01'', ''{}'')', o), 'unknown unit', 'an unknown unit is refused');
  perform t.login('c0000000-0000-0000-0000-000000000003');
  r := b360.my_statements(o, 'br');
  perform t.eq(jsonb_array_length(r), 1, 'a resident reads one statement per period of their unit');
  perform t.eq((r -> 0 -> 'payload' ->> 'paidMinor')::int, 1000, 'the newest published version wins');
  perform t.ok(not (r::text like '%9900%'), 'a resident never sees another unit''s debt');
  perform t.login('c0000000-0000-0000-0000-000000000004');
  perform t.ok((b360.my_statements(o, 'br') -> 0 -> 'payload' ->> 'dueMinor')::int = 9900, 'U2 sees only U2');
  perform t.throws(format('select b360.publish_statement(%L::uuid, ''br'', ''U2'', ''2027-02'', ''{}'')', o), 'FORBIDDEN', 'a resident cannot publish a statement');
  perform t.login('c0000000-0000-0000-0000-000000000007');
  perform t.throws(format('select b360.my_statements(%L::uuid, ''br'')', o), 'FORBIDDEN', 'a contractor reads no statements');
  perform t.login('c0000000-0000-0000-0000-000000000006');
  perform t.throws(format('select b360.my_statements(%L::uuid, ''br'')', o), 'FORBIDDEN', 'an auditor has no unit of their own');
  perform t.throws(format('select b360.publish_statement(%L::uuid, ''br'', ''U1'', ''2027-02'', ''{}'')', o), 'FORBIDDEN', 'an auditor cannot publish');
  perform t.login('c0000000-0000-0000-0000-000000000008');
  perform t.throws(format('select b360.my_statements(%L::uuid, ''br'')', o), 'FORBIDDEN', 'another organisation reads no statements');
  perform t.logout();
  perform t.throws('update b360.statements set payload = ''{}''', 'append-only', 'statements cannot be edited');
  perform t.ok(exists (select 1 from b360.server_audit where action = 'statement.publish'), 'publishing is audited on the server');
end $$;
select 'DONE';
