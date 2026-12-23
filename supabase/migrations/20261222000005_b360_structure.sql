-- Building360 Intelligence V4.0 Final Beta. Server guard for property structure changes.
-- The allocation maths still run in the client core. This guard makes the server refuse a snapshot that
--   * removes or rewrites a unit, a node or a settled change (the register is append-only),
--   * changes the structure without a manager or organisation administrator role,
--   * applies a financially significant change after go-live without a second person (self approval),
--   * starts a financial change on a date that is not the 1st of a month or that falls in a published month,
--   * adds a unit or a weight version that no applied change explains,
--   * rewrites the dated history of a unit that was already billed.
-- Limits are written in docs/SECURITY_AUDIT_RC3.md and docs/STRUCTURE_FEATURE.md.

create function b360.structure_kinds() returns text[] language sql immutable set search_path = '' as $$
  select array['addUnits','setWeights','archiveUnit','activateUnit','merge','split','participation','bindScope']
$$;
revoke execute on function b360.structure_kinds() from public, anon, authenticated;

create function b360.check_structure(p_org uuid, p_building text, p_prev jsonb, p_next jsonb) returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid text := auth.uid()::text;
  v_pu jsonb := coalesce(p_prev -> 'units', '[]'::jsonb);
  v_nu jsonb := coalesce(p_next -> 'units', '[]'::jsonb);
  v_ps jsonb := p_prev #> '{ext,structure}';
  v_ns jsonb := p_next #> '{ext,structure}';
  v_pperiods jsonb := coalesce(p_prev -> 'periods', '[]'::jsonb);
  v_nperiods jsonb := coalesce(p_next -> 'periods', '[]'::jsonb);
  v_pchg jsonb := coalesce(v_ps -> 'changes', '[]'::jsonb);
  v_nchg jsonb := coalesce(v_ns -> 'changes', '[]'::jsonb);
  v_allowed text[];
  v_last_month text;
  v_min_from date;
  r record;
  p record;
  v_planned text[] := '{}';
  v_new_applied int := 0;
begin
  -- The first commit of a book that has no structure yet is the legacy starting point: nothing to compare.
  if p_prev is null and v_ns is null then return; end if;
  -- Nothing to check when neither the unit register nor the structure changed.
  if p_prev is not null and v_pu is not distinct from v_nu and v_ps is not distinct from v_ns then return; end if;

  if not b360.has_role(p_org, p_building, array['org_admin', 'manager']) then
    perform b360.fail('STRUCTURE_FORBIDDEN', 'only a manager or an organisation administrator may change the property structure');
  end if;
  if v_ns is not null and (jsonb_typeof(v_ns) <> 'object' or jsonb_typeof(v_nchg) <> 'array' or jsonb_typeof(coalesce(v_ns -> 'nodes', '[]'::jsonb)) <> 'array') then
    perform b360.fail('STRUCTURE_INVALID', 'structure must hold nodes and changes as lists', '22023');
  end if;

  -- 1. The unit register is append-only and the starting weights never change.
  if exists (
    select 1 from jsonb_array_elements(v_pu) a(e)
    where not exists (select 1 from jsonb_array_elements(v_nu) b(e) where b.e ->> 'code' = a.e ->> 'code' and (b.e -> 'weights') is not distinct from (a.e -> 'weights'))
  ) then perform b360.fail('UNITS_REWRITTEN', 'a unit was removed or its starting weights were changed', '23514'); end if;
  if (select count(distinct x ->> 'code') from jsonb_array_elements(v_nu) x) <> jsonb_array_length(v_nu) then
    perform b360.fail('UNITS_REWRITTEN', 'unit codes must be unique', '23514');
  end if;

  -- 2. Nodes keep their identity.
  if exists (
    select 1 from jsonb_array_elements(coalesce(v_ps -> 'nodes', '[]'::jsonb)) a(e)
    where not exists (
      select 1 from jsonb_array_elements(coalesce(v_ns -> 'nodes', '[]'::jsonb)) b(e)
      where b.e ->> 'id' = a.e ->> 'id' and b.e ->> 'kind' = a.e ->> 'kind' and (b.e ->> 'parentId') is not distinct from (a.e ->> 'parentId') and b.e ->> 'createdAt' = a.e ->> 'createdAt')
  ) then perform b360.fail('STRUCTURE_REWRITTEN', 'a node was removed or its identity was changed', '23514'); end if;

  -- 3. The change list is append-only. A settled change is frozen. A pending change may only be settled.
  if jsonb_array_length(v_nchg) < jsonb_array_length(v_pchg) then perform b360.fail('STRUCTURE_REWRITTEN', 'changes were removed', '23514'); end if;
  for p in select e, i from jsonb_array_elements(v_pchg) with ordinality t(e, i) loop
    if (v_nchg -> (p.i - 1)::int) is null then perform b360.fail('STRUCTURE_REWRITTEN', 'changes were removed', '23514'); end if;
    if p.e ->> 'status' <> 'pending' then
      if (v_nchg -> (p.i - 1)::int) is distinct from p.e then perform b360.fail('STRUCTURE_REWRITTEN', 'a settled change was altered', '23514'); end if;
    else
      if (v_nchg -> (p.i - 1)::int) -> 'input' is distinct from p.e -> 'input' or (v_nchg -> (p.i - 1)::int) ->> 'id' <> p.e ->> 'id'
         or (v_nchg -> (p.i - 1)::int) ->> 'proposedBy' <> p.e ->> 'proposedBy' or (v_nchg -> (p.i - 1)::int) ->> 'kind' <> p.e ->> 'kind' then
        perform b360.fail('STRUCTURE_REWRITTEN', 'a pending change was altered', '23514');
      end if;
    end if;
  end loop;

  -- 4. Newly applied or newly proposed changes. Significance is decided here, not by the client.
  for r in
    select n.e, n.i, (select q.e from jsonb_array_elements(v_pchg) with ordinality q(e, j) where q.j = n.i) as prev_e
    from jsonb_array_elements(v_nchg) with ordinality n(e, i)
    where n.i > jsonb_array_length(v_pchg) or (n.e ->> 'status') is distinct from ((select q.e ->> 'status' from jsonb_array_elements(v_pchg) with ordinality q(e, j) where q.j = n.i))
  loop
    if r.e ->> 'status' = 'pending' then
      if r.e ->> 'proposedBy' is distinct from v_uid then perform b360.fail('STRUCTURE_PROPOSER', 'a proposal must be made in the name of the signed-in user'); end if;
    elsif r.e ->> 'status' in ('rejected', 'withdrawn') then
      if r.e ->> 'decidedBy' is distinct from v_uid then perform b360.fail('STRUCTURE_PROPOSER', 'a decision must be made in the name of the signed-in user'); end if;
    elsif r.e ->> 'status' = 'applied' then
      v_new_applied := v_new_applied + 1;
      if r.e ->> 'kind' = 'addUnits' then
        v_planned := v_planned || array(select u ->> 'code' from jsonb_array_elements(r.e #> '{input,units}') u);
      elsif r.e ->> 'kind' = 'merge' then
        v_planned := v_planned || array[r.e #>> '{input,into,code}'];
      elsif r.e ->> 'kind' = 'split' then
        v_planned := v_planned || array(select u ->> 'code' from jsonb_array_elements(r.e #> '{input,into}') u);
      end if;
      if r.e ->> 'kind' = any (b360.structure_kinds()) then
        -- A financial change starts on the 1st of a month, after every published month.
        if (r.e #>> '{input,from}') !~ '^[0-9]{4}-[0-9]{2}-01$' then perform b360.fail('STRUCTURE_DATE', 'a financial change must start on the 1st of a month'); end if;
        select max(x ->> 'month') into v_last_month from jsonb_array_elements(v_pperiods) x;
        if v_last_month is not null then
          v_min_from := ((v_last_month || '-01')::date + interval '1 month')::date;
          if (r.e #>> '{input,from}')::date < v_min_from then perform b360.fail('STRUCTURE_RETROACTIVE', 'a financial change cannot start in a published month'); end if;
        end if;
        if r.prev_e is null then
          -- Applied in one step: allowed only before the first period was ever published.
          if jsonb_array_length(v_pperiods) > 0 or jsonb_array_length(v_nperiods) > 0 then
            perform b360.fail('STRUCTURE_APPROVAL', 'after go-live a significant change needs a second person to approve it');
          end if;
          if r.e ->> 'mode' is distinct from 'direct' or r.e ->> 'proposedBy' is distinct from v_uid or r.e ->> 'decidedBy' is distinct from v_uid then
            perform b360.fail('STRUCTURE_PROPOSER', 'a direct change must be made in the name of the signed-in user');
          end if;
        else
          -- Pending to applied: a different person approves.
          if r.e ->> 'mode' is distinct from 'approved' or r.e ->> 'decidedBy' is distinct from v_uid or r.e ->> 'proposedBy' = v_uid then
            perform b360.fail('SELF_APPROVAL', 'a different person must approve this change');
          end if;
        end if;
      end if;
    end if;
  end loop;

  -- 5. Every new unit is explained by an applied change of this commit.
  if p_prev is not null and exists (
    select 1 from jsonb_array_elements(v_nu) b(e)
    where not exists (select 1 from jsonb_array_elements(v_pu) a(e) where a.e ->> 'code' = b.e ->> 'code')
      and not (b.e ->> 'code' = any (v_planned))
  ) then perform b360.fail('UNIT_UNEXPLAINED', 'a new unit has no applied change behind it', '23514'); end if;

  -- 6. Dated history of existing units: earlier weight versions and active periods stay as they were after go-live.
  if jsonb_array_length(v_pperiods) > 0 then
    for p in select key as code, value as meta from jsonb_each(coalesce(v_ps -> 'units', '{}'::jsonb)) loop
      declare
        n jsonb := v_ns -> 'units' -> p.code;
        k int;
      begin
        if n is null then perform b360.fail('STRUCTURE_REWRITTEN', 'unit history was removed', '23514'); end if;
        if jsonb_array_length(n -> 'weightVersions') < jsonb_array_length(p.meta -> 'weightVersions') then perform b360.fail('STRUCTURE_REWRITTEN', 'weight history was removed', '23514'); end if;
        for k in 0 .. jsonb_array_length(p.meta -> 'weightVersions') - 1 loop
          if (n -> 'weightVersions' -> k) is distinct from (p.meta -> 'weightVersions' -> k) then perform b360.fail('STRUCTURE_REWRITTEN', 'a weight version that already started was altered', '23514'); end if;
        end loop;
        if jsonb_array_length(n -> 'periods') < jsonb_array_length(p.meta -> 'periods') then perform b360.fail('STRUCTURE_REWRITTEN', 'active periods were removed', '23514'); end if;
        for k in 0 .. jsonb_array_length(p.meta -> 'periods') - 1 loop
          -- An open period may be closed (a "to" date added). Nothing else about it may change.
          if (n -> 'periods' -> k) - 'to' is distinct from (p.meta -> 'periods' -> k) - 'to'
             or ((p.meta -> 'periods' -> k) ? 'to' and (n -> 'periods' -> k) is distinct from (p.meta -> 'periods' -> k)) then
            perform b360.fail('STRUCTURE_REWRITTEN', 'an active period that already started was altered', '23514');
          end if;
        end loop;
      end;
    end loop;
  end if;
  -- 7. A weight version for an existing unit needs an applied change.
  if p_prev is not null and v_new_applied = 0 and exists (
    select 1 from jsonb_each(coalesce(v_ps -> 'units', '{}'::jsonb)) a(k, v)
    where jsonb_array_length(coalesce(v_ns -> 'units' -> a.k -> 'weightVersions', '[]'::jsonb)) > jsonb_array_length(a.v -> 'weightVersions')
       or jsonb_array_length(coalesce(v_ns -> 'units' -> a.k -> 'periods', '[]'::jsonb)) > jsonb_array_length(a.v -> 'periods')
       or (v_ns -> 'units' -> a.k -> 'periods') is distinct from (a.v -> 'periods')
  ) then perform b360.fail('UNIT_UNEXPLAINED', 'weights or active periods changed without an applied change', '23514'); end if;
end $$;
revoke execute on function b360.check_structure(uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- check_snapshot now also runs the structure guard. The earlier checks are unchanged.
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
  perform b360.check_structure(p_org, p_building, p_prev, p_next);
end $$;
revoke execute on function b360.check_snapshot(uuid, text, jsonb, jsonb) from public, anon, authenticated;
revoke execute on all functions in schema b360 from public, anon;
