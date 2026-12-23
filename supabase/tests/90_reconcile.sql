\set ON_ERROR_STOP on
\set QUIET on
-- Server reconciliation and author checks (migration 9), on a full ledger that the client core produced.
\set led `cat "$B360_GOLDEN/server-ledger.json"`
select set_config('t.led', :'led', false) \gset
insert into auth.users(id, email) values
  ('90000000-0000-0000-0000-000000000001', 'adm90@example.invalid'), ('90000000-0000-0000-0000-000000000002', 'mgr90@example.invalid'),
  ('90000000-0000-0000-0000-000000000003', 'tre90@example.invalid'), ('90000000-0000-0000-0000-000000000004', 'own90@example.invalid');
select b360.bootstrap_org('Org R (synthetic)', '90000000-0000-0000-0000-000000000001') as orr \gset
select set_config('t.orr', :'orr', false) \gset
do $$ begin
  perform t.login('90000000-0000-0000-0000-000000000001');
  perform b360.create_building(current_setting('t.orr')::uuid, 'r1', 'R1', '{"street":"Odos","number":"9","postalCode":"11111","city":"Athens","country":"GR"}');
  perform t.logout();
end $$;
insert into b360.memberships(org_id, building_id, user_id, role, unit) values
  (:'orr', 'r1', '90000000-0000-0000-0000-000000000002', 'manager', null), (:'orr', 'r1', '90000000-0000-0000-0000-000000000003', 'treasurer', null), (:'orr', 'r1', '90000000-0000-0000-0000-000000000004', 'owner', 'U1');

do $$ declare
  s jsonb := current_setting('t.led')::jsonb; o uuid := current_setting('t.orr')::uuid; r jsonb; x jsonb; n int;
  mgr text := '90000000-0000-0000-0000-000000000002'; tre text := '90000000-0000-0000-0000-000000000003';
  e jsonb; b jsonb;
begin
  perform t.eq(b360.reconcile_snapshot(s), '[]'::jsonb, 'a full client ledger reconciles on the server with no difference');
  perform b360.check_treasury(null, s);
  perform b360.check_financials(null, s);
  perform t.ok(true, 'the same ledger passes the treasury and allocation checks');
  -- every kind of document is really compared
  perform t.ok(b360.reconcile_snapshot(jsonb_set(s, '{charges,0,amountMinor}', '1')) @> '[{"account":"ar:U1"}]', 'a changed charge is found');
  perform t.ok(b360.reconcile_snapshot(jsonb_set(s, '{payments,1,amountMinor}', '1')) @> '[{"account":"cash"}]', 'a changed cash payment is found');
  perform t.ok(b360.reconcile_snapshot(jsonb_set(s, '{refunds}', '[]')) @> '[{"account":"bank"},{"account":"credit:U1"}]', 'a missing refund is found');
  perform t.ok(b360.reconcile_snapshot(jsonb_set(s, '{reversals}', '[]')) @> '[{"account":"ar:U3"},{"account":"ar:U4"},{"account":"bank"}]', 'missing reversals are found');
  perform t.ok(b360.reconcile_snapshot(jsonb_set(s, '{disbursements}', '[]')) @> '[{"account":"bank"},{"account":"cash"}]', 'missing payments out are found');

  -- commit path, step by step, with real users
  b := s || jsonb_build_object('orgId', o::text, 'buildingId', 'r1', 'charges', '[]'::jsonb, 'expenses', '[]'::jsonb, 'periods', '[]'::jsonb, 'payments', '[]'::jsonb, 'receipts', '[]'::jsonb,
    'reversals', '[]'::jsonb, 'refunds', '[]'::jsonb, 'disbursements', '[]'::jsonb, 'journals', '[]'::jsonb, 'audit', '[]'::jsonb, 'ext', '{"approvals":{"minor":50000}}'::jsonb);
  e := '{"id":"E-1","serviceId":"lift","period":"2027-03","kind":"recurring","amountMinor":60000,"description":"x","evidence":"y","date":"2027-03-01","status":"draft","key":"k"}';
  perform t.login(tre::uuid);
  r := b360.commit_book(o, 'r1', 0, b);
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 1, %L::jsonb)', o, jsonb_set(b, '{expenses}', jsonb_build_array(e || jsonb_build_object('draftedBy', mgr)))), 'ACTOR_MISMATCH', 'a user cannot enter an expense in the name of another');
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 1, %L::jsonb)', o, jsonb_set(b, '{expenses}', jsonb_build_array(e))), 'ACTOR_MISMATCH', 'with a threshold every new expense needs an author');
  x := jsonb_set(b, '{expenses}', jsonb_build_array(e || jsonb_build_object('draftedBy', tre)));
  r := b360.commit_book(o, 'r1', 1, x);
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 2, %L::jsonb)', o, jsonb_set(x, '{expenses,0,approval}', jsonb_build_object('by', mgr))), 'ACTOR_MISMATCH', 'the author cannot type a colleague as the approver');
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 2, %L::jsonb)', o, jsonb_set(x, '{expenses,0,draftedBy}', to_jsonb(mgr))), 'ACTOR_MISMATCH', 'the author cannot be changed');
  perform t.logout();
  perform t.login(mgr::uuid);
  x := jsonb_set(x, '{expenses,0,approval}', jsonb_build_object('by', mgr, 'note', 'ok'));
  r := b360.commit_book(o, 'r1', 2, x);
  perform t.eq((r ->> 'version')::int, 3, 'a second person approves with an own account');
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 3, %L::jsonb)', o, jsonb_set(x, '{expenses,0,amountMinor}', '99999')), 'ACTOR_MISMATCH', 'an approved amount cannot change');
  -- bank account
  x := jsonb_set(x, '{ext,onboarding}', jsonb_build_object('accounts', jsonb_build_array(jsonb_build_object('iban', 'A1', 'requestedBy', mgr)), 'pending', null));
  r := b360.commit_book(o, 'r1', 3, x);
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 4, %L::jsonb)', o, jsonb_set(x, '{ext,onboarding,accounts,1}', jsonb_build_object('iban', 'B2', 'requestedBy', tre, 'approvedBy', mgr), true)), 'APPROVAL_REQUIRED', 'an account change without a saved request is refused');
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 4, %L::jsonb)', o, jsonb_set(x, '{ext,onboarding,accounts,0,iban}', '"B2"')), 'HISTORY_REWRITTEN', 'the account in use cannot be overwritten');
  x := jsonb_set(x, '{ext,onboarding,pending}', jsonb_build_object('iban', 'B2', 'requestedBy', mgr));
  r := b360.commit_book(o, 'r1', 4, x);
  perform t.throws(format('select b360.commit_book(%L, ''r1'', 5, %L::jsonb)', o, jsonb_set(jsonb_set(x, '{ext,onboarding,pending}', 'null'), '{ext,onboarding,accounts,1}', jsonb_build_object('iban', 'B2', 'requestedBy', mgr, 'approvedBy', mgr), true)), 'APPROVAL_REQUIRED', 'the requester cannot approve the new account');
  perform t.logout();
  perform t.login(tre::uuid);
  r := b360.commit_book(o, 'r1', 5, jsonb_set(jsonb_set(x, '{ext,onboarding,pending}', 'null'), '{ext,onboarding,accounts,1}', jsonb_build_object('iban', 'B2', 'requestedBy', mgr, 'approvedBy', tre), true));
  perform t.eq((r ->> 'version')::int, 6, 'another person approves the new account');
  r := b360.reconcile_book(o, 'r1');
  perform t.ok((r ->> 'ok')::boolean and (r ->> 'version')::int = 6, 'reconcile_book answers for the saved version');
  perform t.logout();
  perform t.login('90000000-0000-0000-0000-000000000004');
  perform t.throws(format('select b360.reconcile_book(%L, ''r1'')', o), 'FORBIDDEN', 'an owner cannot read the building reconciliation');
  perform t.logout();
end $$;
