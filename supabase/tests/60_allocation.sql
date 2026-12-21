\set ON_ERROR_STOP on
\set QUIET on
-- Differential test: the SQL allocator (migration 7) against the TypeScript client core, which produced the fixture.
\set cases `cat "$B360_GOLDEN/server-allocation.json"`
select set_config('t.cases', :'cases', false) \gset

do $$ declare
  cs jsonb := current_setting('t.cases')::jsonb; c jsonb; n int := 0; ok_n int := 0; err_n int := 0; got jsonb; want jsonb; failed text := '';
  nxt jsonb; rule jsonb; exp_ jsonb;
begin
  for c in select * from jsonb_array_elements(cs) loop
    n := n + 1;
    nxt := jsonb_build_object('units', c -> 'units', 'managerTerms', c -> 'terms');
    rule := c -> 'rule';
    exp_ := c -> 'expense';
    if c #>> '{expected,kind}' = 'error' then
      begin
        perform * from b360.period_lines(nxt, exp_, rule, c ->> 'month');
        failed := failed || ' ' || (c ->> 'id') || '(no error)';
      exception when others then
        if sqlerrm like '%FINANCE_MISMATCH%' or sqlerrm like '%ALLOCATE_NO_WEIGHT%' then err_n := err_n + 1;
        else failed := failed || ' ' || (c ->> 'id') || '(wrong error: ' || sqlerrm || ')'; end if;
      end;
    else
      select coalesce(jsonb_object_agg(l.unit, l.amount), '{}') into got from b360.period_lines(nxt, exp_, rule, c ->> 'month') l where l.amount <> 0;
      want := c #> '{expected,amounts}';
      if got = want then ok_n := ok_n + 1; else failed := failed || ' ' || (c ->> 'id') || ' got ' || got::text || ' want ' || want::text; end if;
    end if;
  end loop;
  perform t.eq(failed, '', n || ' generated cases: server equals client core (' || ok_n || ' results, ' || err_n || ' refusals)');
  perform t.ok(ok_n > 250 and err_n >= 5, 'the fixture covers results and refusals');
end $$;

-- The EUR 60 manager scenario by hand: manager unit U1 is exempt, U2 pays 8.58, U3 to U8 pay 8.57.
do $$ declare nxt jsonb; rule jsonb; got jsonb; begin
  nxt := jsonb_build_object('units', (select jsonb_agg(jsonb_build_object('code', 'U' || g, 'weights', jsonb_build_object('mil', 100))) from generate_series(1, 8) g),
                            'managerTerms', jsonb_build_array(jsonb_build_object('id','T1','excludedUnits',jsonb_build_array('U1'),'startsInclusive','2026-01-01','endsExclusive','2030-01-01')));
  rule := jsonb_build_object('effectiveFrom','2027-01-01','split',jsonb_build_object('kind','single','method',jsonb_build_object('kind','equal')),'denominator',jsonb_build_object('kind','eligible'),'exclusions','[]'::jsonb,'excludeManagerUnits',true,'midPeriod','reject','rotateRemainder',false);
  select jsonb_object_agg(unit, amount) into got from b360.period_lines(nxt, jsonb_build_object('amountMinor', 6000), rule, '2027-01');
  perform t.eq(got, '{"U2":858,"U3":857,"U4":857,"U5":857,"U6":857,"U7":857,"U8":857}'::jsonb, 'EUR 60 manager scenario: U1 exempt, U2 8.58, U3 to U8 8.57');
  -- a manager change in the middle of the month needs a policy
  nxt := jsonb_set(nxt, '{managerTerms}', jsonb_build_array(
    jsonb_build_object('id','T1','excludedUnits',jsonb_build_array('U1'),'startsInclusive','2026-01-01','endsExclusive','2027-01-16'),
    jsonb_build_object('id','T2','excludedUnits',jsonb_build_array('U3'),'startsInclusive','2027-01-16','endsExclusive','2030-01-01')));
  perform t.throws(format('select * from b360.period_lines(%L::jsonb, %L::jsonb, %L::jsonb, ''2027-01'')', nxt, '{"amountMinor":6000}', rule), 'mid-period', 'a manager change inside the month without a policy is refused');
  select jsonb_object_agg(unit, amount) into got from b360.period_lines(nxt, jsonb_build_object('amountMinor', 6000), rule || '{"midPeriod":"calendarDays"}', '2027-01');
  perform t.eq((select sum(v::bigint) from jsonb_each_text(got) x(k, v)), 6000::numeric, 'calendarDays: the month is split by days and still adds up to EUR 60');
  perform t.ok((got ->> 'U1')::int > 0 and (got ->> 'U3')::int > 0, 'calendarDays: each exempt unit pays for the days it is not exempt');
end $$;
