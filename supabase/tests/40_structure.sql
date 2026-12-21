\set ON_ERROR_STOP on
\set QUIET on
-- Server guard for property structure changes (migration 5). Synthetic data only.
insert into auth.users(id, email) values
  ('d0000000-0000-0000-0000-000000000001', 'adm@example.invalid'), ('d0000000-0000-0000-0000-000000000002', 'mgr@example.invalid'),
  ('d0000000-0000-0000-0000-000000000003', 'trs@example.invalid'), ('d0000000-0000-0000-0000-000000000004', 'aud@example.invalid'),
  ('d0000000-0000-0000-0000-000000000005', 'own@example.invalid'), ('d0000000-0000-0000-0000-000000000006', 'mgr2@example.invalid');
select b360.bootstrap_org('Org S (synthetic)', 'd0000000-0000-0000-0000-000000000001') as os \gset
insert into b360.buildings(org_id, id, name, address) values (:'os', 'bs', 'S', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb);
insert into b360.memberships(org_id, building_id, user_id, role, unit) values
  (:'os', 'bs', 'd0000000-0000-0000-0000-000000000002', 'manager', null),
  (:'os', 'bs', 'd0000000-0000-0000-0000-000000000003', 'treasurer', null),
  (:'os', 'bs', 'd0000000-0000-0000-0000-000000000004', 'auditor', null),
  (:'os', 'bs', 'd0000000-0000-0000-0000-000000000005', 'owner', 'U1'),
  (:'os', 'bs', 'd0000000-0000-0000-0000-000000000006', 'manager', null);
select set_config('t.os', :'os', false) \gset

create function t.unit(code text, mil int) returns jsonb language sql immutable as $$
  select jsonb_build_object('code', code, 'ownerLabel', 'Owner ' || code, 'weights', jsonb_build_object('mil', mil))
$$;
create function t.meta(code text, mil int, from_d text default '1970-01-01') returns jsonb language sql immutable as $$
  select jsonb_build_object('code', code, 'type', 'apartment', 'features', '[]'::jsonb, 'placements', '[]'::jsonb, 'periods', jsonb_build_array(jsonb_build_object('from', from_d)),
    'weightVersions', jsonb_build_array(jsonb_build_object('from', from_d, 'weights', jsonb_build_object('mil', mil))), 'successors', '[]'::jsonb, 'predecessors', '[]'::jsonb)
$$;
create function t.chg(id text, kind text, status text, mode text, proposer uuid, decider uuid, input jsonb) returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('id', id, 'kind', kind, 'input', input, 'reason', 'r', 'significant', true, 'status', status, 'mode', mode,
    'proposedBy', proposer::text, 'proposedAt', '2027-02-10T09:00:00Z', 'decidedBy', decider::text, 'impact', '{}'::jsonb))
$$;
-- A snapshot with a unit register, a structure and optional published periods.
create function t.ssnap(org uuid, units jsonb, metas jsonb, changes jsonb, periods jsonb default '[]') returns jsonb language sql immutable as $$
  select t.snap(org, 'bs') || jsonb_build_object('units', units, 'periods', periods,
    'ext', jsonb_build_object('structure', jsonb_build_object('nodes', jsonb_build_array(jsonb_build_object('id', 'N1', 'kind', 'building', 'name', 'B', 'address', jsonb_build_object('street', 'Test', 'number', '1', 'postalCode', '10000', 'city', 'Athens', 'country', 'GR'), 'createdAt', '2027-01-01T00:00:00Z', 'createdBy', 'x')),
      'units', metas, 'changes', changes, 'groups', '[]'::jsonb, 'bindings', '[]'::jsonb)))
$$;

do $$
declare
  os uuid := current_setting('t.os')::uuid;
  adm uuid := 'd0000000-0000-0000-0000-000000000001'; mgr uuid := 'd0000000-0000-0000-0000-000000000002'; trs uuid := 'd0000000-0000-0000-0000-000000000003';
  mg2 uuid := 'd0000000-0000-0000-0000-000000000006';
  u2 jsonb := jsonb_build_array(t.unit('U1', 100), t.unit('U2', 100));
  m2 jsonb := jsonb_build_object('U1', t.meta('U1', 100), 'U2', t.meta('U2', 100));
  c1 jsonb; s1 jsonb; s2 jsonb; s3 jsonb; per jsonb := jsonb_build_array(jsonb_build_object('month', '2027-01'));
  add3 jsonb := jsonb_build_object('kind', 'addUnits', 'from', '2027-03-01', 'units', jsonb_build_array(jsonb_build_object('code', 'U3')));
  r jsonb;
begin
  -- Before go-live: a manager applies directly.
  perform t.login(mgr);
  c1 := t.chg('CHG-1', 'addUnits', 'applied', 'direct', mgr, mgr, jsonb_build_object('kind', 'addUnits', 'from', '2027-02-01', 'units', jsonb_build_array(jsonb_build_object('code', 'U1'), jsonb_build_object('code', 'U2'))));
  s1 := t.ssnap(os, u2, m2, jsonb_build_array(c1));
  r := b360.commit_book(os, 'bs', 0, t.snap(os, 'bs') || jsonb_build_object('units', '[]'::jsonb));
  r := b360.commit_book(os, 'bs', 1, s1);
  perform t.eq((r ->> 'version')::int, 2, 'a manager commits the structure before go-live');
  perform t.logout();

  -- A treasurer may write the ledger but not the structure.
  perform t.login(trs);
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 2, %L::jsonb)', os, t.ssnap(os, u2 || jsonb_build_array(t.unit('U3', 100)), m2, jsonb_build_array(c1))), 'STRUCTURE_FORBIDDEN', 'a treasurer cannot change the structure');
  r := b360.commit_book(os, 'bs', 2, s1);
  perform t.eq((r ->> 'version')::int, 3, 'a treasurer can still commit an unchanged structure');
  perform t.logout();

  perform t.login(mgr);
  -- The register is append-only.
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 3, %L::jsonb)', os, t.ssnap(os, jsonb_build_array(t.unit('U1', 100)), jsonb_build_object('U1', t.meta('U1', 100)), jsonb_build_array(c1))), 'UNITS_REWRITTEN', 'a unit cannot be removed');
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 3, %L::jsonb)', os, t.ssnap(os, jsonb_build_array(t.unit('U1', 999), t.unit('U2', 100)), m2, jsonb_build_array(c1))), 'UNITS_REWRITTEN', 'starting weights cannot be rewritten');
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 3, %L::jsonb)', os, t.ssnap(os, u2 || jsonb_build_array(t.unit('U3', 100)), m2 || jsonb_build_object('U3', t.meta('U3', 100)), jsonb_build_array(c1))), 'UNIT_UNEXPLAINED', 'a new unit needs an applied change');
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 3, %L::jsonb)', os, t.ssnap(os, u2, m2, jsonb_build_array(c1 || jsonb_build_object('reason', 'edited')))), 'STRUCTURE_REWRITTEN', 'a settled change cannot be altered');
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 3, %L::jsonb)', os, t.ssnap(os, u2, m2, '[]'::jsonb)), 'STRUCTURE_REWRITTEN', 'changes cannot be removed');
  -- A date rule: financial changes start on the 1st.
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 3, %L::jsonb)', os, t.ssnap(os, u2 || jsonb_build_array(t.unit('U3', 100)), m2 || jsonb_build_object('U3', t.meta('U3', 100)),
    jsonb_build_array(c1, t.chg('CHG-2', 'addUnits', 'applied', 'direct', mgr, mgr, jsonb_build_object('kind', 'addUnits', 'from', '2027-03-15', 'units', jsonb_build_array(jsonb_build_object('code', 'U3'))))))), 'STRUCTURE_DATE', 'a change must start on the 1st of a month');
  -- A direct change in the name of someone else is refused.
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 3, %L::jsonb)', os, t.ssnap(os, u2 || jsonb_build_array(t.unit('U3', 100)), m2 || jsonb_build_object('U3', t.meta('U3', 100)),
    jsonb_build_array(c1, t.chg('CHG-2', 'addUnits', 'applied', 'direct', adm, adm, add3)))), 'STRUCTURE_PROPOSER', 'a change cannot be made in the name of another user');
  -- A valid direct add before go-live.
  s2 := t.ssnap(os, u2 || jsonb_build_array(t.unit('U3', 100)), m2 || jsonb_build_object('U3', t.meta('U3', 100, '2027-03-01')), jsonb_build_array(c1, t.chg('CHG-2', 'addUnits', 'applied', 'direct', mgr, mgr, add3)));
  r := b360.commit_book(os, 'bs', 3, s2);
  perform t.eq((r ->> 'version')::int, 4, 'a direct add before go-live is accepted');
  perform t.logout();

  -- After go-live: a published period exists.
  perform t.login(mgr);
  s3 := s2 || jsonb_build_object('periods', per);
  r := b360.commit_book(os, 'bs', 4, s3);
  perform t.eq((r ->> 'version')::int, 5, 'a period is published');
  -- A direct significant change is refused.
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 5, %L::jsonb)', os, t.ssnap(os, u2 || jsonb_build_array(t.unit('U3', 100), t.unit('U4', 100)), m2 || jsonb_build_object('U3', t.meta('U3', 100, '2027-03-01'), 'U4', t.meta('U4', 100, '2027-04-01')),
    jsonb_build_array(c1, t.chg('CHG-2', 'addUnits', 'applied', 'direct', mgr, mgr, add3), t.chg('CHG-3', 'addUnits', 'applied', 'direct', mgr, mgr, jsonb_build_object('kind', 'addUnits', 'from', '2027-04-01', 'units', jsonb_build_array(jsonb_build_object('code', 'U4'))))), per)),
    'STRUCTURE_APPROVAL', 'after go-live a direct significant change is refused');
  -- A proposal is accepted and stays pending.
  c1 := t.chg('CHG-3', 'archiveUnit', 'pending', null, mgr, null, jsonb_build_object('kind', 'archiveUnit', 'from', '2027-04-01', 'unit', 'U2', 'reason', 'x'));
  s1 := t.ssnap(os, u2 || jsonb_build_array(t.unit('U3', 100)), m2 || jsonb_build_object('U3', t.meta('U3', 100, '2027-03-01')),
    jsonb_build_array(t.chg('CHG-1', 'addUnits', 'applied', 'direct', mgr, mgr, jsonb_build_object('kind', 'addUnits', 'from', '2027-02-01', 'units', jsonb_build_array(jsonb_build_object('code', 'U1'), jsonb_build_object('code', 'U2')))), t.chg('CHG-2', 'addUnits', 'applied', 'direct', mgr, mgr, add3), c1), per);
  r := b360.commit_book(os, 'bs', 5, s1);
  perform t.eq((r ->> 'version')::int, 6, 'a pending proposal is accepted');
  -- The proposer cannot approve their own change.
  s2 := jsonb_set(s1, '{ext,structure,changes,2}', t.chg('CHG-3', 'archiveUnit', 'applied', 'approved', mgr, mgr, c1 -> 'input'));
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 6, %L::jsonb)', os, s2), 'SELF_APPROVAL', 'a proposer cannot approve their own change');
  perform t.logout();
  -- A second manager approves. The archived period is closed, nothing else about the unit changes.
  perform t.login(mg2);
  s2 := jsonb_set(s1, '{ext,structure,changes,2}', t.chg('CHG-3', 'archiveUnit', 'applied', 'approved', mgr, mg2, c1 -> 'input'));
  s2 := jsonb_set(s2, '{ext,structure,units,U2,periods,0,to}', '"2027-04-01"');
  r := b360.commit_book(os, 'bs', 6, s2);
  perform t.eq((r ->> 'version')::int, 7, 'a second person approves and the change is applied');
  -- A date in a published month is refused (retroactive).
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 7, %L::jsonb)', os, jsonb_set(s2, '{ext,structure,changes}', (s2 #> '{ext,structure,changes}') || jsonb_build_array(
      t.chg('CHG-4', 'archiveUnit', 'applied', 'approved', mgr, mg2, jsonb_build_object('kind', 'archiveUnit', 'from', '2027-01-01', 'unit', 'U1', 'reason', 'x'))))), 'STRUCTURE_RETROACTIVE', 'a change that starts in a published month is refused');
  -- Dated history is frozen: an old weight version cannot be rewritten, an old period cannot be moved.
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 7, %L::jsonb)', os, jsonb_set(s2, '{ext,structure,units,U1,weightVersions,0,weights,mil}', '5')), 'STRUCTURE_REWRITTEN', 'a started weight version cannot be rewritten');
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 7, %L::jsonb)', os, jsonb_set(s2, '{ext,structure,units,U1,periods,0,from}', '"2020-01-01"')), 'STRUCTURE_REWRITTEN', 'an active period cannot be moved');
  perform t.throws(format('select b360.commit_book(%L, ''bs'', 7, %L::jsonb)', os, jsonb_set(s2, '{ext,structure,units,U1,periods,0,to}', '"2027-06-01"')), 'UNIT_UNEXPLAINED', 'a unit cannot be archived without an applied change');
  perform t.logout();
  -- Every denial is a hard error, so the version did not move.
  perform t.ok((select max(version) from b360.book_versions where org_id = os and building_id = 'bs') = 7, 'refused commits stored nothing');
end $$;
