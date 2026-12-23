-- Migration 7: the server recomputes EVERY allocation method (single, mixed, fixed plus remainder, explicit, measured),
-- exemptions, manager terms, mid-period policy and rotation. It mirrors packages/domain/src/allocation.ts.
-- A snapshot whose charges differ from the server result is refused. No AI, no client trust.
set search_path = '';

-- One expense, one set of exclusions, one rotation offset.
create function b360.alloc_expense(p_amount bigint, p_units jsonb, p_split jsonb, p_den jsonb, p_participants jsonb, p_excluded text[], p_offset int, p_explicit jsonb, p_measured jsonb)
returns table (unit text, amount bigint) language plpgsql stable set search_path = '' as $$
declare
  v_elig text[]; v_idx int[]; v_n int; v_off int; v_kind text; v_tot bigint[]; v_to bigint := p_amount;
  v_f bigint; v_comps jsonb; v_cn int; v_parts bigint[]; v_camt bigint[]; v_w bigint[]; v_tie int[]; v_part bigint[];
  v_m jsonb; v_wn text; v_val text; v_den numeric; v_sum bigint; c int; k int; ex record;
begin
  if p_amount is null or p_amount < 0 then perform b360.fail('AMOUNT_INVALID', 'expense amount must be whole cents', '23514'); end if;
  select array_agg(u.e ->> 'code' order by u.i), array_agg(u.i::int order by u.i) into v_elig, v_idx
  from jsonb_array_elements(p_units) with ordinality u(e, i)
  where (p_participants is null or jsonb_typeof(p_participants) <> 'array' or exists (select 1 from jsonb_array_elements_text(p_participants) p where p = u.e ->> 'code'))
    and not ((u.e ->> 'code') = any (coalesce(p_excluded, '{}')));
  v_n := coalesce(array_length(v_elig, 1), 0);
  if v_n = 0 then perform b360.fail('FINANCE_MISMATCH', 'no eligible units', '23514'); end if;
  v_off := (((coalesce(p_offset, 0) % v_n) + v_n) % v_n);
  v_tot := array_fill(0::bigint, array[v_n]);
  v_kind := p_split ->> 'kind';
  if v_kind = 'single' then v_comps := jsonb_build_array(jsonb_build_object('parts', 1, 'method', p_split -> 'method'));
  elsif v_kind = 'fixedPlusRemainder' then
    if (p_split ->> 'fixedPerUnitMinor') !~ '^[0-9]{1,15}$' then perform b360.fail('FINANCE_MISMATCH', 'fixed amount per unit is not whole cents', '23514'); end if;
    v_f := (p_split ->> 'fixedPerUnitMinor')::bigint;
    if v_f * v_n > p_amount then perform b360.fail('FINANCE_MISMATCH', 'fixed amounts exceed the expense amount', '23514'); end if;
    for k in 1 .. v_n loop v_tot[k] := v_f; end loop;
    v_to := p_amount - v_f * v_n;
    v_comps := jsonb_build_array(jsonb_build_object('parts', 1, 'method', p_split -> 'remainder'));
  elsif v_kind = 'mixed' then
    v_comps := p_split -> 'components';
    if jsonb_typeof(v_comps) <> 'array' or jsonb_array_length(v_comps) = 0
       or (select count(distinct x ->> 'id') from jsonb_array_elements(v_comps) x) <> jsonb_array_length(v_comps)
       or exists (select 1 from jsonb_array_elements(v_comps) x where (x ->> 'parts') !~ '^[1-9][0-9]{0,9}$') then
      perform b360.fail('FINANCE_MISMATCH', 'a mixed split needs unique components with positive whole parts', '23514');
    end if;
  elsif v_kind = 'explicit' then
    v_comps := '[]'::jsonb;
    if p_explicit is null or jsonb_typeof(p_explicit) <> 'object' then perform b360.fail('FINANCE_MISMATCH', 'an explicit split needs per-unit amounts on the expense', '23514'); end if;
    v_sum := 0;
    for ex in select key, value from jsonb_each_text(p_explicit) loop
      if ex.value !~ '^[0-9]{1,15}$' then perform b360.fail('FINANCE_MISMATCH', 'an explicit amount is not whole cents', '23514'); end if;
      k := array_position(v_elig, ex.key);
      if k is null then perform b360.fail('FINANCE_MISMATCH', 'explicit amount for a unit that is not eligible: ' || ex.key, '23514'); end if;
      v_tot[k] := ex.value::bigint; v_sum := v_sum + ex.value::bigint;
    end loop;
    if v_sum <> p_amount then perform b360.fail('FINANCE_MISMATCH', 'explicit amounts do not add up to the expense', '23514'); end if;
  else
    perform b360.fail('FINANCE_MISMATCH', 'unknown split kind', '23514');
  end if;
  v_cn := jsonb_array_length(v_comps);
  if v_cn = 1 then v_camt := array[v_to];
  elsif v_cn > 1 then
    select array_agg((x ->> 'parts')::bigint order by i) into v_parts from jsonb_array_elements(v_comps) with ordinality t(x, i);
    v_camt := b360.allocate_minor(v_to, v_parts, (select array_agg(g - 1) from generate_series(1, v_cn) g));
  end if;
  v_tie := (select array_agg(((g - 1 - v_off) % v_n + v_n) % v_n order by g) from generate_series(1, v_n) g);
  for c in 1 .. v_cn loop
    v_m := (v_comps -> (c - 1)) -> 'method';
    v_w := array_fill(0::bigint, array[v_n]);
    for k in 1 .. v_n loop
      if v_m ->> 'kind' = 'equal' then v_w[k] := 1;
      else
        v_wn := v_m ->> 'weight';
        if left(v_wn, 9) = 'measured:' then v_val := coalesce(p_measured -> substr(v_wn, 10) ->> v_elig[k], '0');
        else v_val := (p_units -> (v_idx[k] - 1) -> 'weights') ->> v_wn;
        end if;
        if v_val is null or v_val !~ '^[0-9]{1,15}$' then perform b360.fail('FINANCE_MISMATCH', 'unit ' || v_elig[k] || ' has no valid "' || coalesce(v_wn, '?') || '" weight', '23514'); end if;
        v_w[k] := v_val::bigint;
      end if;
    end loop;
    v_den := (select sum(w) from unnest(v_w) w);
    if v_m ->> 'kind' = 'weighted' and p_den ->> 'kind' = 'fixedTotal' and v_den <> (p_den ->> 'total')::numeric then
      perform b360.fail('FINANCE_MISMATCH', 'eligible weights sum to ' || v_den || ', the rule requires ' || (p_den ->> 'total'), '23514');
    end if;
    v_part := b360.allocate_minor(v_camt[c], v_w, v_tie);
    for k in 1 .. v_n loop v_tot[k] := v_tot[k] + v_part[k]; end loop;
  end loop;
  if (select sum(t) from unnest(v_tot) t) <> p_amount then perform b360.fail('FINANCE_MISMATCH', 'allocated sum differs from the expense amount', '23514'); end if;
  return query select v_elig[g], v_tot[g] from generate_series(1, v_n) g;
end $$;
revoke execute on function b360.alloc_expense(bigint, jsonb, jsonb, jsonb, jsonb, text[], int, jsonb, jsonb) from public, anon, authenticated;

-- One expense in one period: manager terms, exemptions, mid-period policy, rotation.
create function b360.period_lines(p_next jsonb, p_exp jsonb, p_rule jsonb, p_month text)
returns table (unit text, amount bigint) language plpgsql stable set search_path = '' as $$
declare
  v_start date := (p_month || '-01')::date; v_end date; v_units jsonb; v_codes text[]; v_terms jsonb := coalesce(p_next -> 'managerTerms', '[]'::jsonb);
  v_part jsonb; v_custom text[]; v_pts date[]; v_segn int; v_split text := p_rule #>> '{split,kind}'; v_mid text := coalesce(p_rule ->> 'midPeriod', 'reject');
  v_manager boolean := coalesce((p_rule ->> 'excludeManagerUnits')::boolean, false);
  v_off int; v_days bigint[]; v_seg bigint[]; v_acc jsonb := '{}'; v_excl text[]; v_term jsonb; v_from date; v_to date; s int; r record; v_cur jsonb;
  v_amount bigint := (p_exp ->> 'amountMinor')::bigint;
begin
  v_end := (v_start + interval '1 month')::date;
  select jsonb_agg(jsonb_build_object('code', u.code, 'weights', u.weights) order by u.ord), array_agg(u.code order by u.ord) into v_units, v_codes from b360.units_at(p_next, v_start) u;
  if v_units is null then perform b360.fail('FINANCE_MISMATCH', 'no unit bills in ' || p_month, '23514'); end if;
  -- participants and custom exclusions only count for units that bill in this month
  if jsonb_typeof(p_rule -> 'participants') = 'array' then
    select coalesce(jsonb_agg(p), '[]'::jsonb) into v_part from jsonb_array_elements_text(p_rule -> 'participants') p where p = any (v_codes);
  end if;
  select coalesce(array_agg(x ->> 'unit'), '{}') into v_custom from jsonb_array_elements(coalesce(p_rule -> 'exclusions', '[]'::jsonb)) x where (x ->> 'unit') = any (v_codes);
  v_off := case when coalesce((p_rule ->> 'rotateRemainder')::boolean, false)
                then b360.month_index(p_month) - b360.month_index(substr(p_rule ->> 'effectiveFrom', 1, 7)) else 0 end;
  -- segments
  if v_manager then
    select array_agg(d order by d) into v_pts from (
      select v_start as d union select v_end
      union select (t ->> 'startsInclusive')::date from jsonb_array_elements(v_terms) t where (t ->> 'startsInclusive')::date > v_start and (t ->> 'startsInclusive')::date < v_end
      union select (t ->> 'endsExclusive')::date from jsonb_array_elements(v_terms) t where (t ->> 'endsExclusive')::date > v_start and (t ->> 'endsExclusive')::date < v_end) q;
  else
    v_pts := array[v_start, v_end];
  end if;
  v_segn := array_length(v_pts, 1) - 1;
  if v_segn > 1 and v_split = 'explicit' then perform b360.fail('FINANCE_MISMATCH', 'explicit amounts cannot be split across manager terms', '23514'); end if;
  if v_segn > 1 and v_mid = 'reject' then perform b360.fail('FINANCE_MISMATCH', 'a manager changes inside ' || p_month || ' and the rule has no mid-period policy', '23514'); end if;
  if v_segn > 1 and v_mid = 'calendarDays' then
    v_days := (select array_agg((v_pts[g + 1] - v_pts[g])::bigint order by g) from generate_series(1, v_segn) g);
    v_seg := b360.allocate_minor(v_amount, v_days, (select array_agg(g - 1) from generate_series(1, v_segn) g));
  else
    v_seg := array[v_amount];
  end if;
  for s in 1 .. case when v_segn > 1 and v_mid = 'calendarDays' then v_segn else 1 end loop
    v_from := v_pts[s];
    v_term := null;
    if v_manager then
      select t into v_term from jsonb_array_elements(v_terms) with ordinality tt(t, i) where (t ->> 'startsInclusive')::date <= v_from and v_from < (t ->> 'endsExclusive')::date order by i limit 1;
    end if;
    v_excl := v_custom;
    if v_term is not null then
      select v_excl || coalesce(array_agg(x), '{}') into v_excl from jsonb_array_elements_text(coalesce(v_term -> 'excludedUnits', '[]'::jsonb)) x where x = any (v_codes);
    end if;
    for r in select * from b360.alloc_expense(v_seg[s], v_units, p_rule -> 'split', p_rule -> 'denominator', v_part, v_excl, v_off, p_exp -> 'explicitAmounts', p_exp -> 'measured') loop
      v_acc := jsonb_set(v_acc, array[r.unit], to_jsonb(coalesce((v_acc ->> r.unit)::bigint, 0) + r.amount));
    end loop;
  end loop;
  return query select key, value::bigint from jsonb_each_text(v_acc);
end $$;
revoke execute on function b360.period_lines(jsonb, jsonb, jsonb, text) from public, anon, authenticated;

-- check_financials: same guards as migration 6, but section (c) now covers every allocation method.
create or replace function b360.check_financials(p_prev jsonb, p_next jsonb) returns void language plpgsql stable set search_path = '' as $$
declare
  per record; ex record; ch record;
  v_exp jsonb; v_svc jsonb; v_rule jsonb; v_start date; v_n int; v_off int; v_total bigint; v_sum bigint;
  v_codes text[]; v_w bigint[]; v_tie int[]; v_amt bigint[]; v_den numeric; k int; v_eligible int;
  v_prev_months text[]; v_calc jsonb; k_unit text;
begin
  p_prev := coalesce(p_prev, '{}'::jsonb); -- a first version is checked like any other: every period in it is new
  -- Published money records are append-only. A list that existed must still be a list.
  if exists (select 1 from unnest(array['charges','periods','payments','receipts','reversals','expenses']) as lst(nm) where jsonb_typeof(p_prev -> lst.nm) = 'array' and jsonb_typeof(p_next -> lst.nm) is distinct from 'array') then
    perform b360.fail('HISTORY_REWRITTEN', 'a money list was removed from the snapshot', '23514');
  end if;
  perform b360.require_prefix('charges', p_prev -> 'charges', p_next -> 'charges');
  perform b360.require_prefix('periods', p_prev -> 'periods', p_next -> 'periods');
  perform b360.require_prefix('payments', p_prev -> 'payments', p_next -> 'payments');
  perform b360.require_prefix('receipts', p_prev -> 'receipts', p_next -> 'receipts');
  perform b360.require_prefix('reversals', p_prev -> 'reversals', p_next -> 'reversals');
  -- A published expense never changes.
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_prev -> 'expenses', '[]'::jsonb)) a(e)
    where a.e ->> 'status' = 'published'
      and not exists (select 1 from jsonb_array_elements(coalesce(p_next -> 'expenses', '[]'::jsonb)) b(e) where b.e = a.e)
  ) then perform b360.fail('HISTORY_REWRITTEN', 'a published expense was changed or removed', '23514'); end if;
  -- Charge amounts are positive whole cents, payments add up.
  if exists (select 1 from jsonb_array_elements(coalesce(p_next -> 'charges', '[]'::jsonb)) c(e) where (c.e ->> 'amountMinor') !~ '^[0-9]{1,15}$') then
    perform b360.fail('AMOUNT_INVALID', 'a charge amount is not a whole number of cents', '23514');
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_next -> 'payments', '[]'::jsonb)) p(e)
    where (p.e ->> 'amountMinor') !~ '^[0-9]{1,15}$'
       or (p.e ->> 'amountMinor')::numeric <> (p.e ->> 'unappliedMinor')::numeric + coalesce((select sum((a ->> 'amountMinor')::numeric) from jsonb_array_elements(p.e -> 'allocations') a), 0)
  ) then perform b360.fail('PAYMENT_UNBALANCED', 'a payment does not equal its allocations plus the unapplied part', '23514'); end if;

  select coalesce(array_agg(x ->> 'month'), '{}') into v_prev_months from jsonb_array_elements(coalesce(p_prev -> 'periods', '[]'::jsonb)) x;
  for per in select e from jsonb_array_elements(coalesce(p_next -> 'periods', '[]'::jsonb)) x(e) where not ((x.e ->> 'month') = any (v_prev_months)) loop
    v_start := ((per.e ->> 'month') || '-01')::date;
    for ex in select (eid #>> '{}') as id from jsonb_array_elements(per.e -> 'expenseIds') eid loop
      select e into v_exp from jsonb_array_elements(p_next -> 'expenses') x(e) where x.e ->> 'id' = ex.id;
      if v_exp is null then perform b360.fail('FINANCE_MISMATCH', 'period ' || (per.e ->> 'month') || ' names expense ' || ex.id || ' that does not exist', '23514'); end if;
      v_total := (v_exp ->> 'amountMinor')::bigint;
      select coalesce(sum((c.e ->> 'amountMinor')::bigint), 0) into v_sum from jsonb_array_elements(p_next -> 'charges') c(e) where c.e ->> 'expenseId' = ex.id and c.e ->> 'kind' = 'expense';
      -- (a) conservation: what is charged to units equals the expense
      if v_sum <> v_total then perform b360.fail('FINANCE_MISMATCH', 'expense ' || ex.id || ' is ' || v_total || ' but its charges add up to ' || v_sum, '23514'); end if;
      -- (b) every charge belongs to a known unit and this period
      if exists (select 1 from jsonb_array_elements(p_next -> 'charges') c(e) where c.e ->> 'expenseId' = ex.id and (not exists (select 1 from jsonb_array_elements(p_next -> 'units') u(x) where u.x ->> 'code' = c.e ->> 'unit') or c.e ->> 'periodMonth' is distinct from per.e ->> 'month')) then
        perform b360.fail('FINANCE_MISMATCH', 'a charge of expense ' || ex.id || ' names an unknown unit or another period', '23514');
      end if;
      -- (c) the server recomputes the whole allocation: every method, exemptions, manager terms, rotation.
      select e into v_svc from jsonb_array_elements(p_next -> 'services') x(e) where x.e ->> 'id' = v_exp ->> 'serviceId';
      select r into v_rule from jsonb_array_elements(coalesce(v_svc -> 'rules', '[]'::jsonb)) x(r) where (x.r ->> 'effectiveFrom')::date <= v_start order by (x.r ->> 'effectiveFrom')::date desc limit 1;
      if v_rule is null then perform b360.fail('FINANCE_MISMATCH', 'expense ' || ex.id || ' has no rule that is effective in ' || (per.e ->> 'month'), '23514'); end if;
      select coalesce(jsonb_object_agg(l.unit, l.amount), '{}'::jsonb) into v_calc from b360.period_lines(p_next, v_exp, v_rule, per.e ->> 'month') l;
      for k_unit in
        select u from (select jsonb_object_keys(v_calc) u union select c.e ->> 'unit' from jsonb_array_elements(p_next -> 'charges') c(e) where c.e ->> 'expenseId' = ex.id and c.e ->> 'kind' = 'expense') z
      loop
        select coalesce(sum((c.e ->> 'amountMinor')::bigint), 0) into v_sum from jsonb_array_elements(p_next -> 'charges') c(e) where c.e ->> 'expenseId' = ex.id and c.e ->> 'unit' = k_unit and c.e ->> 'kind' = 'expense';
        if v_sum <> coalesce((v_calc ->> k_unit)::bigint, 0) then
          perform b360.fail('FINANCE_MISMATCH', 'expense ' || ex.id || ', unit ' || k_unit || ': the server computes ' || coalesce((v_calc ->> k_unit)::bigint, 0) || ' but the snapshot charges ' || v_sum, '23514');
        end if;
      end loop;
    end loop;
  end loop;
end $$;
revoke execute on function b360.check_financials(jsonb, jsonb) from public, anon, authenticated;
revoke execute on all functions in schema b360 from public, anon;
