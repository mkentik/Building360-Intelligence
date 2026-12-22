\set ON_ERROR_STOP on
\set QUIET on
-- Platform operators, company administration, complexes and shared expenses on the server (migration 8).
insert into auth.users(id, email) values
  ('f0000000-0000-0000-0000-000000000001', 'operator@example.invalid'), ('f0000000-0000-0000-0000-000000000002', 'cadm@example.invalid'),
  ('f0000000-0000-0000-0000-000000000003', 'mgr1@example.invalid'), ('f0000000-0000-0000-0000-000000000004', 'mgr2@example.invalid'),
  ('f0000000-0000-0000-0000-000000000005', 'other@example.invalid'), ('f0000000-0000-0000-0000-000000000006', 'newadmin@example.invalid');
insert into b360.platform_operators(user_id) values ('f0000000-0000-0000-0000-000000000001');
select b360.bootstrap_org('Company F (synthetic)', 'f0000000-0000-0000-0000-000000000002') as of \gset
select set_config('t.of', :'of', false) \gset
select b360.bootstrap_org('Company G (synthetic)', 'f0000000-0000-0000-0000-000000000005') as og \gset
select set_config('t.og', :'og', false) \gset

do $$ declare of uuid := current_setting('t.of')::uuid; og uuid := current_setting('t.og')::uuid; a jsonb := '{"street":"Odos","number":"5","postalCode":"11111","city":"Athens","country":"GR"}'; r jsonb; neworg uuid; begin
  -- platform operator: counts only
  perform t.login('f0000000-0000-0000-0000-000000000001');
  r := b360.platform_list_orgs();
  perform t.eq((select count(*) from jsonb_array_elements(r) x where (x ->> 'orgId')::uuid in (of, og))::int, 2, 'the operator sees both companies');
  perform t.ok(r::text not like '%mgr1%' and r::text not like '%address%' and (r -> 0) ? 'buildings' and (r -> 0) ? 'members' and not ((r -> 0) ? 'address'), 'the operator list holds counts, not people or addresses');
  perform t.throws(format('select b360.load_book(%L, ''x'')', of), 'FORBIDDEN', 'the operator cannot read a company ledger');
  perform t.throws(format('select b360.list_company(%L)', of), 'FORBIDDEN', 'the operator cannot read the company building list');
  perform t.throws('select b360.platform_create_org(''New Co'', ''no-such-user-70@example.invalid'')', 'USER_NOT_FOUND', 'a company needs an administrator who already has an account');
  neworg := b360.platform_create_org('New Co (synthetic)', 'newadmin@example.invalid');
  perform t.ok(not exists (select 1 from b360.memberships where org_id = neworg), 'the operator cannot read the memberships of the company it created');
  perform t.logout();
  perform t.ok(exists (select 1 from b360.memberships where org_id = neworg and role = 'org_admin' and user_id = 'f0000000-0000-0000-0000-000000000006'), 'the operator creates a company with its first administrator');
  perform t.login('f0000000-0000-0000-0000-000000000001');
  perform t.throws(format('select b360.platform_set_org_status(%L, ''suspended'', ''x'')', neworg), 'REASON_REQUIRED', 'suspension needs a reason');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000002');
  perform t.throws('select b360.platform_list_orgs()', 'FORBIDDEN', 'a company administrator is not an operator');
  perform t.throws('select b360.platform_create_org(''X'', ''cadm@example.invalid'')', 'FORBIDDEN', 'a company administrator cannot create companies');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000001', 'aal1');
  perform t.throws('select b360.platform_list_orgs()', 'FORBIDDEN', 'the operator needs the second sign-in step');
  perform t.logout();

  -- company administration
  perform t.login('f0000000-0000-0000-0000-000000000002');
  perform b360.create_building(of, 'f1', 'Building F1', a);
  perform b360.create_building(of, 'f2', 'Building F2', a || '{"number":"6"}');
  perform b360.create_building(of, 'f3', 'Building F3', a || '{"number":"7"}');
  perform t.eq(jsonb_array_length(b360.list_company(of) -> 'buildings'), 3, 'the company administrator lists the buildings with their identity');
  perform t.ok((b360.list_company(of) -> 'buildings' -> 0 -> 'address' ->> 'city') = 'Athens', 'the list carries the postal address');
  perform t.throws(format('select b360.create_complex(%L, ''c1'', ''One'', %L::jsonb)', of, '[{"building":"f1","weight":1}]'), 'INVALID_COMPLEX', 'a complex needs two buildings');
  perform t.throws(format('select b360.create_complex(%L, ''c1'', ''One'', %L::jsonb)', of, '[{"building":"f1","weight":1},{"building":"zz","weight":1}]'), 'foreign key', 'a building of another company cannot join a complex');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000005');
  perform b360.create_building(og, 'g1', 'Building G1', a);
  perform t.throws(format('select b360.create_complex(%L, ''c1'', ''One'', %L::jsonb)', of, '[{"building":"f1","weight":1},{"building":"f2","weight":1}]'), 'FORBIDDEN', 'another company cannot create a complex here');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000002');
  perform b360.create_complex(of, 'c1', 'Complex One', '[{"building":"f1","weight":2},{"building":"f2","weight":1},{"building":"f3","weight":1}]');
  perform t.eq(jsonb_array_length(b360.list_company(of) -> 'complexes'), 1, 'the complex is stored');
  perform t.throws(format('select b360.create_complex(%L, ''c2'', ''Mix'', %L::jsonb)', of, '[{"building":"f1","weight":1},{"building":"g1","weight":1}]'), 'foreign key', 'a building of another company is refused by the database');
  perform t.logout();
end $$;

insert into b360.memberships(org_id, building_id, user_id, role) values
  (:'of', 'f1', 'f0000000-0000-0000-0000-000000000003', 'manager'), (:'of', 'f2', 'f0000000-0000-0000-0000-000000000004', 'manager');

do $$ declare of uuid := current_setting('t.of')::uuid; r jsonb; r2 jsonb; s jsonb; v int; ok1 jsonb; begin
  -- shared expenses
  perform t.login('f0000000-0000-0000-0000-000000000002');
  perform t.throws(format('select b360.record_shared_expense(%L, ''c1'', ''sx-2027-02-a'', ''2027-02'', 100001, ''Shared lift'')', of), 'FORBIDDEN', 'an organisation administrator cannot record the expense alone (separation of duties)');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000003');
  perform t.throws(format('select b360.record_shared_expense(%L, ''c1'', ''bad'', ''2027-02'', 100001, ''x'')', of), 'INVALID_SHARED_EXPENSE', 'a short key is refused');
  perform t.throws(format('select b360.record_shared_expense(%L, ''c1'', ''sx-2027-02-a'', ''2027-02'', 0, ''x'')', of), 'INVALID_SHARED_EXPENSE', 'a zero amount is refused');
  r := b360.record_shared_expense(of, 'c1', 'sx-2027-02-a', '2027-02', 100001, 'Shared lift');
  perform t.eq((select sum(value::bigint) from jsonb_each_text(r -> 'shares')), 100001::numeric, 'the shares add up to the expense exactly (no double counting)');
  perform t.eq(r -> 'shares', '{"f1":50001,"f2":25000,"f3":25000}'::jsonb, 'weights 2:1:1: f1 pays half and gets the spare cent (largest remainder)');
  r2 := b360.record_shared_expense(of, 'c1', 'sx-2027-02-a', '2027-02', 100001, 'Shared lift');
  perform t.ok((r2 ->> 'repeat')::boolean and r2 -> 'shares' = r -> 'shares', 'the same key returns the same shares, nothing new');
  perform t.throws(format('select b360.record_shared_expense(%L, ''c1'', ''sx-2027-02-a'', ''2027-02'', 100002, ''Shared lift'')', of), 'IDEMPOTENCY_CONFLICT', 'the same key with another amount is refused');
  perform t.eq(jsonb_array_length(b360.reconcile_complex(of, 'c1')), 1, 'only one shared expense exists after the repeat');
  perform t.eq(jsonb_array_length(b360.my_open_shares(of, 'f1')), 1, 'the manager of f1 sees the open share');
  perform t.throws(format('select b360.my_open_shares(%L, ''f2'')', of), 'FORBIDDEN', 'a manager sees only the shares of a building where they have a role');
  perform t.ok((b360.reconcile_complex(of, 'c1') -> 0 ->> 'balanced')::boolean, 'reconciliation: the shares equal the expense');
  -- posting into the building ledger
  s := t.snap(of, 'f1') || jsonb_build_object('expenses', jsonb_build_array(jsonb_build_object('id', 'EX1', 'status', 'draft', 'serviceId', 'S1', 'amountMinor', 49999, 'sharedRef', jsonb_build_object('sharedId', 'sx-2027-02-a'))));
  perform t.throws(format('select b360.commit_book(%L, ''f1'', 0, %L::jsonb)', of, s), 'SHARED_AMOUNT', 'a building cannot post another amount than its share');
  s := jsonb_set(s, '{expenses,0,amountMinor}', '50001');
  perform t.throws(format('select b360.commit_book(%L, ''f1'', 0, %L::jsonb)', of, jsonb_set(s, '{expenses,0,sharedRef,sharedId}', '"sx-nope-0001"')), 'SHARED_UNKNOWN', 'an unknown shared expense is refused');
  perform t.eq((b360.commit_book(of, 'f1', 0, s) ->> 'version')::int, 1, 'the building posts its exact share into its own ledger');
  perform t.eq(jsonb_array_length(b360.my_open_shares(of, 'f1')), 0, 'the share is no longer open');
  perform t.throws(format('select b360.commit_book(%L, ''f1'', 1, %L::jsonb)', of, jsonb_set(s, '{expenses}', (s -> 'expenses') || jsonb_build_array(jsonb_build_object('id', 'EX2', 'status', 'draft', 'serviceId', 'S1', 'amountMinor', 50001, 'sharedRef', jsonb_build_object('sharedId', 'sx-2027-02-a'))))), 'SHARED_ALREADY_POSTED', 'the same share cannot be posted twice');
  perform t.ok((b360.reconcile_complex(of, 'c1') -> 0 ->> 'posted')::int = 1, 'reconciliation counts one posting');
  perform t.logout();
  -- the second building keeps its own ledger and cannot post the share of the first
  perform t.login('f0000000-0000-0000-0000-000000000004');
  s := t.snap(of, 'f2') || jsonb_build_object('expenses', jsonb_build_array(jsonb_build_object('id', 'EXB', 'status', 'draft', 'serviceId', 'S1', 'amountMinor', 50000, 'sharedRef', jsonb_build_object('sharedId', 'sx-2027-02-a'))));
  perform t.throws(format('select b360.commit_book(%L, ''f2'', 0, %L::jsonb)', of, s), 'SHARED_AMOUNT', 'building f2 cannot post the share of f1 (its own share is 25 000)');
  perform t.eq((b360.load_book(of, 'f2') ->> 'version')::int, 0, 'building f2 ledger is unchanged and independent');
  perform t.logout();
end $$;

do $$ declare of uuid := current_setting('t.of')::uuid; begin
  -- suspension
  perform t.login('f0000000-0000-0000-0000-000000000001');
  perform b360.platform_set_org_status(of, 'suspended', 'Synthetic test reason');
  perform t.ok((select (x ->> 'status') = 'suspended' from jsonb_array_elements(b360.platform_list_orgs()) x where (x ->> 'orgId')::uuid = of), 'the company shows as suspended');
  perform t.ok(jsonb_array_length(b360.platform_log_list()) >= 2, 'the operator log records the actions');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000002');
  perform t.throws(format('select b360.create_building(%L, ''f9'', ''Late'', %L::jsonb)', of, '{"street":"Odos","number":"9","postalCode":"11111","city":"Athens","country":"GR"}'), 'ORG_SUSPENDED', 'a suspended company cannot create a building');
  perform t.throws(format('select b360.create_complex(%L, ''c9'', ''X'', %L::jsonb)', of, '[{"building":"f1","weight":1},{"building":"f2","weight":1}]'), 'ORG_SUSPENDED', 'a suspended company cannot create a complex');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000003');
  perform t.throws(format('select b360.record_shared_expense(%L, ''c1'', ''sx-2027-03-a'', ''2027-03'', 5000, ''x'')', of), 'ORG_SUSPENDED', 'a suspended company cannot record a shared expense');
  perform t.throws(format('select b360.commit_book(%L, ''f1'', 1, %L::jsonb)', of, t.snap(of, 'f1')), 'ORG_SUSPENDED', 'a suspended company cannot commit a ledger change');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000001');
  perform b360.platform_set_org_status(of, 'active', 'Synthetic reactivation');
  perform t.logout();
  perform t.login('f0000000-0000-0000-0000-000000000003');
  perform t.ok((b360.record_shared_expense(of, 'c1', 'sx-2027-03-a', '2027-03', 5000, 'After reactivation') ->> 'id') is not null, 'after reactivation the company works again');
  perform t.logout();
  perform t.throws('update b360.platform_log set reason = ''x''', 'append-only', 'the operator log cannot be edited');
  perform t.throws('delete from b360.shared_shares', 'append-only', 'clients cannot delete shared shares');
end $$;
