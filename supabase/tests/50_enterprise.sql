\set ON_ERROR_STOP on
\set QUIET on
-- Enterprise guards: mandatory building address, server recomputation of charges, append-only money records.
insert into auth.users(id, email) values
  ('e0000000-0000-0000-0000-000000000001', 'eadm@example.invalid'), ('e0000000-0000-0000-0000-000000000002', 'emgr@example.invalid'),
  ('e0000000-0000-0000-0000-000000000003', 'eoth@example.invalid');
select b360.bootstrap_org('Org E (synthetic)', 'e0000000-0000-0000-0000-000000000001') as oe \gset
select set_config('t.oe', :'oe', false) \gset

do $$ declare oe uuid := current_setting('t.oe')::uuid; a jsonb := '{"street":"Odos","number":"5","postalCode":"11111","city":"Athens","country":"GR"}'; begin
  -- 1. Building identity
  perform t.login('e0000000-0000-0000-0000-000000000001');
  perform t.throws(format('select b360.create_building(%L, ''e1'', ''No address'', null)', oe), 'ADDRESS_REQUIRED', 'a building without an address is refused');
  perform t.throws(format('select b360.create_building(%L, ''e1'', ''Bad'', %L::jsonb)', oe, '{"street":"Odos","number":"5","postalCode":"11111","city":"Athens"}'), 'ADDRESS_REQUIRED', 'an address without a country is refused');
  perform t.throws(format('select b360.create_building(%L, ''e1'', ''Bad'', %L::jsonb)', oe, '{"street":"Odos","number":"5","postalCode":"11111","city":"Athens","country":"Greece"}'), 'ADDRESS_REQUIRED', 'a country must be a two-letter code');
  perform t.throws(format('select b360.create_building(%L, ''e1'', ''Bad coord'', %L::jsonb, 37000000, null)', oe, a), 'INVALID_COORDINATE', 'a latitude without a longitude is refused');
  perform b360.create_building(oe, 'e1', 'Building E1', a, 37983800, 23727500);
  perform t.ok(exists (select 1 from b360.buildings where org_id = oe and id = 'e1' and address ->> 'city' = 'Athens' and lat_micro = 37983800), 'a building with a full address is created');
  perform t.throws(format('select b360.create_building(%L, ''e1'', ''Again'', %L::jsonb)', oe, a), 'duplicate', 'the id is never reused');
  perform b360.update_building_identity(oe, 'e1', 'Building E1 renamed', a || '{"number":"7"}'::jsonb);
  perform t.eq((select address ->> 'number' from b360.buildings where org_id = oe and id = 'e1'), '7', 'identity is edited by an org admin');
  perform t.throws(format('select b360.update_building_identity(%L, ''e1'', ''x'', null)', oe), 'ADDRESS_REQUIRED', 'an edit cannot remove the address');
  perform t.logout();
  perform t.throws('update b360.buildings set id = ''zz'' where id = ''e1''', 'ID_IMMUTABLE', 'the building id never changes');
  perform t.login('e0000000-0000-0000-0000-000000000003');
  perform t.throws(format('select b360.create_building(%L, ''e2'', ''Not mine'', %L::jsonb)', oe, a), 'FORBIDDEN', 'a user outside the organisation cannot create a building');
  perform t.logout();
end $$;

-- A manager for the building
insert into b360.memberships(org_id, building_id, user_id, role, unit) values (:'oe', 'e1', 'e0000000-0000-0000-0000-000000000002', 'manager', null);

do $$ declare oe uuid := current_setting('t.oe')::uuid; s jsonb; s1 jsonb; bad jsonb; r jsonb; v int; j jsonb; jp jsonb;
  rule jsonb := jsonb_build_object('id','R1','effectiveFrom','2027-01-01','split',jsonb_build_object('kind','single','method',jsonb_build_object('kind','weighted','weight','mil')),
                'denominator',jsonb_build_object('kind','eligible'),'exclusions','[]'::jsonb,'excludeManagerUnits',false,'midPeriod','reject','rotateRemainder',true);
begin
  -- 2. allocate_minor mirrors the client core
  perform t.eq(b360.allocate_minor(130001, array[600,300,600], array[0,1,2]), array[52001,26000,52000]::bigint[], 'allocate_minor: spare cent goes to the first on a tie');
  perform t.eq(b360.allocate_minor(10, array[1,1,1], array[1,2,0]), array[3,3,4]::bigint[], 'allocate_minor: tie order decides who gets the spare cent');
  perform t.eq((select sum(x) from unnest(b360.allocate_minor(99999, array[333,333,334,7], array[0,1,2,3])) x), 99999::numeric, 'allocate_minor: always conserves the amount');
  perform t.throws('select b360.allocate_minor(10, array[0,0], array[0,1])', 'ALLOCATE_NO_WEIGHT', 'allocate_minor: no weight is refused');

  -- 3. A published period
  s := jsonb_build_object('version', 1, 'orgId', oe::text, 'buildingId', 'e1', 'name', 'E1',
    'units', jsonb_build_array(jsonb_build_object('code','A','weights',jsonb_build_object('mil',600)), jsonb_build_object('code','B','weights',jsonb_build_object('mil',300)), jsonb_build_object('code','C','weights',jsonb_build_object('mil',600))),
    'journals','[]'::jsonb,'audit','[]'::jsonb,'payments','[]'::jsonb,'receipts','[]'::jsonb,'reversals','[]'::jsonb,
    'services', jsonb_build_array(jsonb_build_object('id','S1','rules',jsonb_build_array(rule))),
    'expenses', jsonb_build_array(jsonb_build_object('id','X1','serviceId','S1','period','2027-02','amountMinor',130001,'status','published')),
    'periods', jsonb_build_array(jsonb_build_object('month','2027-02','expenseIds',jsonb_build_array('X1'),'chargeIds',jsonb_build_array('C1','C2','C3'))),
    'charges', jsonb_build_array(
      jsonb_build_object('id','C1','kind','expense','unit','A','amountMinor',52001,'expenseId','X1','periodMonth','2027-02'),
      jsonb_build_object('id','C2','kind','expense','unit','B','amountMinor',26000,'expenseId','X1','periodMonth','2027-02'),
      jsonb_build_object('id','C3','kind','expense','unit','C','amountMinor',52000,'expenseId','X1','periodMonth','2027-02')));
  perform t.login('e0000000-0000-0000-0000-000000000002');
  -- period 2027-02 and rule effective 2027-01: offset 1, so the spare cent goes to the second eligible unit in tie order.
  bad := s;
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 0, %L::jsonb)', oe, s), 'FINANCE_MISMATCH', 'the server recomputes: a spare cent on the wrong unit is refused (rotation applied)');
  -- The correct shares with the rotation of one place: the tie order is B, C, A. A and C have the largest remainder (.4), so C gets the cent.
  s1 := jsonb_set(jsonb_set(jsonb_set(s, '{charges,0,amountMinor}', '52000'), '{charges,1,amountMinor}', '26000'), '{charges,2,amountMinor}', '52001');
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 0, %L::jsonb)', oe, jsonb_set(s1, '{charges,0,amountMinor}', '52500')), 'FINANCE_MISMATCH', 'charges that do not add up to the expense are refused');
  -- The ledger must carry the same amounts as the charges and payments (migration 9).
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 0, %L::jsonb)', oe, s1), 'LEDGER_MISMATCH', 'charges without ledger entries are refused');
  j := jsonb_build_object('id','J-1','seq',1,'eventKey','charge:C1','lines',jsonb_build_array(
    jsonb_build_object('account','ar:A','debit',52000,'credit',0), jsonb_build_object('account','ar:B','debit',26000,'credit',0), jsonb_build_object('account','ar:C','debit',52001,'credit',0),
    jsonb_build_object('account','revenue:contributions','debit',0,'credit',130001)));
  jp := jsonb_build_object('id','J-2','seq',2,'eventKey','payment:P1','lines',jsonb_build_array(
    jsonb_build_object('account','bank','debit',1000,'credit',0), jsonb_build_object('account','ar:A','debit',0,'credit',500), jsonb_build_object('account','credit:A','debit',0,'credit',500)));
  s1 := jsonb_set(s1, '{journals}', jsonb_build_array(j));
  r := b360.commit_book(oe, 'e1', 0, s1);
  perform t.eq((r ->> 'version')::int, 1, 'the server accepts the charges it computes itself');
  v := 1;
  -- Append only
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 1, %L::jsonb)', oe, jsonb_set(s1, '{charges,0,amountMinor}', '52001')), 'HISTORY_REWRITTEN', 'a published charge cannot be changed');
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 1, %L::jsonb)', oe, jsonb_set(s1, '{charges}', (s1 -> 'charges') - 0)), 'HISTORY_REWRITTEN', 'a published charge cannot be removed');
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 1, %L::jsonb)', oe, s1 - 'charges'), 'HISTORY_REWRITTEN', 'the charge list cannot be dropped');
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 1, %L::jsonb)', oe, jsonb_set(s1, '{expenses,0,amountMinor}', '999')), 'HISTORY_REWRITTEN', 'a published expense cannot be changed');
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 1, %L::jsonb)', oe, jsonb_set(s1, '{periods}', '[]')), 'HISTORY_REWRITTEN', 'a published period cannot be removed');
  -- Payments must balance
  perform t.throws(format('select b360.commit_book(%L, ''e1'', 1, %L::jsonb)', oe, jsonb_set(s1, '{payments}', jsonb_build_array(jsonb_build_object('id','P1','unit','A','amountMinor',1000,'unappliedMinor',100,'allocations',jsonb_build_array(jsonb_build_object('chargeId','C1','amountMinor',500)))))), 'PAYMENT_UNBALANCED', 'a payment must equal its allocations plus the unapplied part');
  r := b360.commit_book(oe, 'e1', 1, jsonb_set(jsonb_set(s1, '{journals}', jsonb_build_array(j, jp)), '{payments}', jsonb_build_array(jsonb_build_object('id','P1','unit','A','method','bank','amountMinor',1000,'unappliedMinor',500,'allocations',jsonb_build_array(jsonb_build_object('chargeId','C1','amountMinor',500))))));
  perform t.eq((r ->> 'version')::int, 2, 'a balanced payment is accepted');
  -- A unit archived by the structure module does not take part
  perform t.logout();
end $$;

-- 4. Active building nodes in the snapshot need an address
do $$ declare oe uuid := current_setting('t.oe')::uuid; s jsonb; r jsonb; begin
  perform t.login('e0000000-0000-0000-0000-000000000002');
  s := t.snap(oe, 'e1');
  r := b360.load_book(oe, 'e1');
  -- Keep the saved history: only the address may be the reason for the refusal.
  s := jsonb_set(r -> 'snapshot', '{ext}', jsonb_build_object('structure', jsonb_build_object('nodes', jsonb_build_array(jsonb_build_object('id','N1','kind','building','name','No addr','status','active')))));
  perform t.throws(format('select b360.commit_book(%L, ''e1'', %s, %L::jsonb)', oe, (r ->> 'version'), s), 'BUILDING_ADDRESS_REQUIRED', 'an active building node without an address is refused');
  perform t.logout();
end $$;
