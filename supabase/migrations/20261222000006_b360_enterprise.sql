-- Building360 Intelligence V4.0 Final Beta. Enterprise guards.
--   1. A building must have a full postal address (street, number, postal code, city, two-letter country). The id never changes.
--   2. The server recomputes the financial result of every newly published period and refuses a snapshot that differs
--      from it (largest-remainder allocation in integer minor units, the same rule as the client core).
--   3. Published money records (charges, payments, receipts, periods, reversals) are append-only and published expenses never change.
-- What the server does NOT do is written in docs/STRUCTURE_FEATURE.md (split kinds it does not recompute, measured weights).

/* ---------------- 1. building identity ---------------- */
alter table b360.buildings add column address jsonb, add column lat_micro integer, add column lon_micro integer;

create function b360.valid_address(a jsonb) returns boolean language sql immutable set search_path = '' as $$
  select a is not null and jsonb_typeof(a) = 'object'
    and char_length(btrim(coalesce(a ->> 'street', ''))) between 1 and 120
    and char_length(btrim(coalesce(a ->> 'number', ''))) between 1 and 20
    and char_length(btrim(coalesce(a ->> 'postalCode', ''))) between 1 and 12
    and char_length(btrim(coalesce(a ->> 'city', ''))) between 1 and 80
    and coalesce(a ->> 'country', '') ~ '^[A-Z]{2}$'
$$;
revoke execute on function b360.valid_address(jsonb) from public, anon, authenticated;

create function b360.buildings_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if not b360.valid_address(new.address) then
      perform b360.fail('ADDRESS_REQUIRED', 'a building needs a full postal address: street, number, postal code, city and country', '23514');
    end if;
  else
    if new.id is distinct from old.id or new.org_id is distinct from old.org_id then
      perform b360.fail('ID_IMMUTABLE', 'the building id and organisation never change', '23514');
    end if;
    if old.address is not null and not b360.valid_address(new.address) then
      perform b360.fail('ADDRESS_REQUIRED', 'a building keeps a full postal address', '23514');
    end if;
  end if;
  if (new.lat_micro is null) <> (new.lon_micro is null) or abs(coalesce(new.lat_micro, 0)) > 90000000 or abs(coalesce(new.lon_micro, 0)) > 180000000 then
    perform b360.fail('INVALID_COORDINATE', 'latitude and longitude are required together, in micro-degrees', '23514');
  end if;
  return new;
end $$;
create trigger buildings_guard before insert or update on b360.buildings for each row execute function b360.buildings_guard();

drop function b360.create_building(uuid, text, text);
create function b360.create_building(p_org uuid, p_id text, p_name text, p_address jsonb, p_lat integer default null, p_lon integer default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  insert into b360.buildings(org_id, id, name, address, lat_micro, lon_micro) values (p_org, p_id, p_name, p_address, p_lat, p_lon);
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_id, auth.uid(), 'building.create', jsonb_build_object('name', p_name, 'address', p_address));
end $$;
grant execute on function b360.create_building(uuid, text, text, jsonb, integer, integer) to authenticated;

create function b360.update_building_identity(p_org uuid, p_id text, p_name text, p_address jsonb, p_lat integer default null, p_lon integer default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  update b360.buildings set name = p_name, address = p_address, lat_micro = p_lat, lon_micro = p_lon where org_id = p_org and id = p_id;
  if not found then perform b360.fail('NOT_FOUND', 'unknown building', 'P0002'); end if;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_id, auth.uid(), 'building.identity.update', jsonb_build_object('name', p_name, 'address', p_address));
end $$;
grant execute on function b360.update_building_identity(uuid, text, text, jsonb, integer, integer) to authenticated;

-- A snapshot that holds structure nodes may not hold an active building without a full postal address.
create function b360.check_identity(p_next jsonb) returns void language plpgsql stable set search_path = '' as $$
declare r record;
begin
  for r in select e from jsonb_array_elements(coalesce(p_next #> '{ext,structure,nodes}', '[]'::jsonb)) x(e)
           where x.e ->> 'kind' = 'building' and coalesce(x.e ->> 'status', 'active') = 'active' loop
    if not b360.valid_address(r.e -> 'address') then
      perform b360.fail('BUILDING_ADDRESS_REQUIRED', 'building "' || coalesce(r.e ->> 'name', '?') || '" needs a full postal address: street, number, postal code, city and country', '23514');
    end if;
  end loop;
end $$;
revoke execute on function b360.check_identity(jsonb) from public, anon, authenticated;

/* ---------------- 2. server-side financial calculation ---------------- */
-- Largest-remainder allocation. p_tie holds the rank (0 = first) of each key in the tie order. Same result as the client core.
create function b360.allocate_minor(p_amount bigint, p_weights bigint[], p_tie integer[]) returns bigint[] language plpgsql immutable set search_path = '' as $$
declare
  n int := coalesce(array_length(p_weights, 1), 0);
  den numeric := 0;
  out bigint[] := '{}';
  rem numeric[] := '{}';
  assigned bigint := 0;
  left_over bigint;
  i int;
  best int;
begin
  if n = 0 or p_amount < 0 or coalesce(array_length(p_tie, 1), 0) <> n then raise exception 'ALLOCATE_INVALID'; end if;
  for i in 1 .. n loop
    if p_weights[i] < 0 then raise exception 'ALLOCATE_INVALID'; end if;
    den := den + p_weights[i];
  end loop;
  if den <= 0 then raise exception 'ALLOCATE_NO_WEIGHT'; end if;
  for i in 1 .. n loop
    out[i] := floor((p_amount::numeric * p_weights[i]) / den)::bigint;
    rem[i] := (p_amount::numeric * p_weights[i]) - (out[i]::numeric * den);
    assigned := assigned + out[i];
  end loop;
  left_over := p_amount - assigned;
  while left_over > 0 loop
    best := null;
    for i in 1 .. n loop
      if rem[i] >= 0 and (best is null or rem[i] > rem[best] or (rem[i] = rem[best] and p_tie[i] < p_tie[best])) then best := i; end if;
    end loop;
    out[best] := out[best] + 1;
    rem[best] := -1; -- each key can take at most one extra cent
    left_over := left_over - 1;
  end loop;
  return out;
end $$;
grant execute on function b360.allocate_minor(bigint, bigint[], integer[]) to authenticated;

create function b360.month_index(m text) returns integer language sql immutable set search_path = '' as $$
  select (substr(m, 1, 4)::int * 12 + substr(m, 6, 2)::int - 1)
$$;
revoke execute on function b360.month_index(text) from public, anon, authenticated;

-- Units that bill in a month (start = first day) and their weights then, in register order.
create function b360.units_at(p_next jsonb, p_start date) returns table (code text, weights jsonb, ord int) language sql stable set search_path = '' as $$
  select u.e ->> 'code',
         coalesce(
           (select v ->> 'weights' from jsonb_array_elements(p_next #> array['ext','structure','units', u.e ->> 'code', 'weightVersions']) with ordinality w(v, j)
             where (v ->> 'from')::date <= p_start order by (v ->> 'from')::date desc, j desc limit 1),
           (u.e -> 'weights')::text)::jsonb,
         (u.i - 1)::int
  from jsonb_array_elements(p_next -> 'units') with ordinality u(e, i)
  where (p_next #> array['ext','structure','units', u.e ->> 'code']) is null
     or exists (
       select 1 from jsonb_array_elements(p_next #> array['ext','structure','units', u.e ->> 'code', 'periods']) pr(p)
       where (p ->> 'from')::date <= p_start and (p ->> 'to' is null or p_start < (p ->> 'to')::date))
$$;
revoke execute on function b360.units_at(jsonb, date) from public, anon, authenticated;

create function b360.check_financials(p_prev jsonb, p_next jsonb) returns void language plpgsql stable set search_path = '' as $$
declare
  per record; ex record; ch record;
  v_exp jsonb; v_svc jsonb; v_rule jsonb; v_start date; v_n int; v_off int; v_total bigint; v_sum bigint;
  v_codes text[]; v_w bigint[]; v_tie int[]; v_amt bigint[]; v_den numeric; k int; v_eligible int;
  v_prev_months text[];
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
      -- (c) recomputation for single-method rules: equal or weighted, with participants and exclusions, no measured weights.
      select e into v_svc from jsonb_array_elements(p_next -> 'services') x(e) where x.e ->> 'id' = v_exp ->> 'serviceId';
      select r into v_rule from jsonb_array_elements(coalesce(v_svc -> 'rules', '[]'::jsonb)) x(r) where (x.r ->> 'effectiveFrom')::date <= v_start order by (x.r ->> 'effectiveFrom')::date desc limit 1;
      if v_rule is null or v_rule #>> '{split,kind}' <> 'single' or (v_exp -> 'measured') is not null or coalesce((v_rule ->> 'excludeManagerUnits')::boolean, false)
         or jsonb_array_length(coalesce(p_next -> 'managerTerms', '[]'::jsonb)) > 0 and coalesce((v_rule ->> 'excludeManagerUnits')::boolean, false) then
        continue;
      end if;
      select array_agg(u.code order by u.ord) into v_codes from b360.units_at(p_next, v_start) u
        where (v_rule -> 'participants' is null or jsonb_typeof(v_rule -> 'participants') = 'null' or exists (select 1 from jsonb_array_elements_text(v_rule -> 'participants') p where p = u.code))
          and not exists (select 1 from jsonb_array_elements(coalesce(v_rule -> 'exclusions', '[]'::jsonb)) x where x ->> 'unit' = u.code);
      v_n := coalesce(array_length(v_codes, 1), 0);
      if v_n = 0 then perform b360.fail('FINANCE_MISMATCH', 'expense ' || ex.id || ' has no eligible unit', '23514'); end if;
      v_off := case when coalesce((v_rule ->> 'rotateRemainder')::boolean, false) then (b360.month_index(per.e ->> 'month') - b360.month_index(substr(v_rule ->> 'effectiveFrom', 1, 7))) else 0 end;
      v_off := ((v_off % v_n) + v_n) % v_n;
      v_w := '{}'; v_tie := '{}';
      for k in 1 .. v_n loop
        if v_rule #>> '{split,method,kind}' = 'equal' then v_w[k] := 1;
        else v_w[k] := coalesce((select (u.weights ->> (v_rule #>> '{split,method,weight}'))::bigint from b360.units_at(p_next, v_start) u where u.code = v_codes[k]), -1);
        end if;
        v_tie[k] := ((k - 1 - v_off) % v_n + v_n) % v_n;
      end loop;
      if exists (select 1 from unnest(v_w) w where w < 0) then continue; end if; -- a weight is missing: the client core would have refused it; the server does not guess
      v_den := (select sum(w) from unnest(v_w) w);
      if v_rule #>> '{denominator,kind}' = 'fixedTotal' and v_den <> (v_rule #>> '{denominator,total}')::numeric then
        perform b360.fail('FINANCE_MISMATCH', 'expense ' || ex.id || ': eligible weights sum to ' || v_den || ', the rule requires ' || (v_rule #>> '{denominator,total}'), '23514');
      end if;
      v_amt := b360.allocate_minor(v_total, v_w, v_tie);
      for k in 1 .. v_n loop
        select coalesce(sum((c.e ->> 'amountMinor')::bigint), 0) into v_sum from jsonb_array_elements(p_next -> 'charges') c(e) where c.e ->> 'expenseId' = ex.id and c.e ->> 'unit' = v_codes[k] and c.e ->> 'kind' = 'expense';
        if v_sum <> v_amt[k] then
          perform b360.fail('FINANCE_MISMATCH', 'expense ' || ex.id || ', unit ' || v_codes[k] || ': the server computes ' || v_amt[k] || ' but the snapshot charges ' || v_sum, '23514');
        end if;
      end loop;
    end loop;
  end loop;
end $$;
revoke execute on function b360.check_financials(jsonb, jsonb) from public, anon, authenticated;

-- check_snapshot now also runs the identity and financial guards. The earlier checks are unchanged.
create or replace function b360.check_snapshot(p_org uuid, p_building text, p_prev jsonb, p_next jsonb) returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_bad int;
begin
  if p_next is null or jsonb_typeof(p_next) <> 'object' then perform b360.fail('SNAPSHOT_INVALID', 'snapshot must be an object', '22023'); end if;
  if octet_length(p_next::text) > 8 * 1024 * 1024 then perform b360.fail('SNAPSHOT_TOO_LARGE', 'snapshot is larger than 8 MiB', '54000'); end if;
  if p_next ->> 'version' is distinct from '1' then perform b360.fail('SNAPSHOT_INVALID', 'unsupported snapshot version', '22023'); end if;
  if p_next ->> 'orgId' is distinct from p_org::text or p_next ->> 'buildingId' is distinct from p_building then
    perform b360.fail('TENANT_MISMATCH', 'snapshot belongs to another organisation or building');
  end if;
  if jsonb_typeof(p_next -> 'journals') is distinct from 'array' or jsonb_typeof(p_next -> 'audit') is distinct from 'array'
     or jsonb_typeof(p_next -> 'units') is distinct from 'array' then
    perform b360.fail('SNAPSHOT_INVALID', 'journals, audit and units must be arrays', '22023');
  end if;
  select count(*) into v_bad
  from jsonb_array_elements(p_next -> 'journals') j(e)
  where jsonb_typeof(j.e -> 'lines') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(j.e -> 'lines') l(x) where (l.x ->> 'debit') !~ '^[0-9]{1,15}$' or (l.x ->> 'credit') !~ '^[0-9]{1,15}$')
     or (select coalesce(sum(((l.x ->> 'debit'))::numeric), 0) from jsonb_array_elements(j.e -> 'lines') l(x))
        <> (select coalesce(sum(((l.x ->> 'credit'))::numeric), 0) from jsonb_array_elements(j.e -> 'lines') l(x));
  if v_bad > 0 then perform b360.fail('JOURNAL_UNBALANCED', v_bad || ' journal(s) do not balance', '23514'); end if;
  if p_prev is not null then
    perform b360.require_prefix('journals', p_prev -> 'journals', p_next -> 'journals');
    perform b360.require_prefix('audit', p_prev -> 'audit', p_next -> 'audit');
  end if;
  perform b360.check_identity(p_next);
  perform b360.check_financials(p_prev, p_next);
  perform b360.check_structure(p_org, p_building, p_prev, p_next);
end $$;
revoke execute on function b360.check_snapshot(uuid, text, jsonb, jsonb) from public, anon, authenticated;
revoke execute on all functions in schema b360 from public, anon;
