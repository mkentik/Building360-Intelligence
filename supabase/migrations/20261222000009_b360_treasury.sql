-- Migration 9: server-side checks for supplier payments, manager reimbursements and expense approvals.
-- The client computes; the database refuses a snapshot that breaks these rules.
create or replace function b360.account_balance(p_next jsonb, p_account text, p_credit_normal boolean) returns numeric language sql stable set search_path = '' as $$
  select coalesce(sum(case when p_credit_normal then (l.x ->> 'credit')::numeric - (l.x ->> 'debit')::numeric else (l.x ->> 'debit')::numeric - (l.x ->> 'credit')::numeric end), 0)
  from jsonb_array_elements(coalesce(p_next -> 'journals', '[]'::jsonb)) j(e), jsonb_array_elements(j.e -> 'lines') l(x)
  where l.x ->> 'account' = p_account
$$;

create or replace function b360.check_treasury(p_prev jsonb, p_next jsonb) returns void language plpgsql stable set search_path = '' as $$
declare
  v_thr numeric; v_bad text; v_dis numeric; v_jr numeric;
begin
  p_prev := coalesce(p_prev, '{}'::jsonb);
  if jsonb_typeof(p_prev -> 'disbursements') = 'array' and jsonb_typeof(p_next -> 'disbursements') is distinct from 'array' then
    perform b360.fail('HISTORY_REWRITTEN', 'the disbursement list was removed', '23514');
  end if;
  perform b360.require_prefix('disbursements', p_prev -> 'disbursements', p_next -> 'disbursements');
  -- Each payment out is a positive whole number of cents with a known kind and source.
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_next -> 'disbursements', '[]'::jsonb)) d(e)
    where coalesce(d.e ->> 'amountMinor', '') !~ '^[1-9][0-9]{0,14}$'
       or coalesce(d.e ->> 'kind', '') not in ('supplier', 'reimbursement')
       or coalesce(d.e ->> 'source', '') not in ('bank', 'cash', 'manager')
       or ((d.e ->> 'kind') = 'reimbursement' and (d.e ->> 'source') = 'manager')
       or coalesce(btrim(d.e ->> 'reference'), '') = ''
  ) then perform b360.fail('DISBURSEMENT_INVALID', 'a payment out has a bad amount, kind, source or reference', '23514'); end if;
  -- The list and the ledger agree: supplier payments equal the debits to payable:supplier booked by "disb:" journals.
  select coalesce(sum((d.e ->> 'amountMinor')::numeric), 0) into v_dis from jsonb_array_elements(coalesce(p_next -> 'disbursements', '[]'::jsonb)) d(e) where d.e ->> 'kind' = 'supplier';
  select coalesce(sum((l.x ->> 'debit')::numeric), 0) into v_jr
    from jsonb_array_elements(coalesce(p_next -> 'journals', '[]'::jsonb)) j(e), jsonb_array_elements(j.e -> 'lines') l(x)
    where (j.e ->> 'eventKey') like 'disb:%' and l.x ->> 'account' = 'payable:supplier';
  if v_dis <> v_jr then perform b360.fail('DISBURSEMENT_MISMATCH', 'supplier payments are ' || v_dis || ' but the ledger shows ' || v_jr, '23514'); end if;
  select coalesce(sum((d.e ->> 'amountMinor')::numeric), 0) into v_dis from jsonb_array_elements(coalesce(p_next -> 'disbursements', '[]'::jsonb)) d(e) where d.e ->> 'kind' = 'reimbursement';
  select coalesce(sum((l.x ->> 'debit')::numeric), 0) into v_jr
    from jsonb_array_elements(coalesce(p_next -> 'journals', '[]'::jsonb)) j(e), jsonb_array_elements(j.e -> 'lines') l(x)
    where (j.e ->> 'eventKey') like 'disb:%' and l.x ->> 'account' = 'payable:manager-advance';
  if v_dis <> v_jr then perform b360.fail('DISBURSEMENT_MISMATCH', 'reimbursements are ' || v_dis || ' but the ledger shows ' || v_jr, '23514'); end if;
  -- Nothing is paid that is not owed, and cash cannot be negative.
  if b360.account_balance(p_next, 'payable:supplier', true) < 0 then perform b360.fail('OVERPAID_SUPPLIER', 'supplier payments exceed the unpaid supplier invoices', '23514'); end if;
  if b360.account_balance(p_next, 'payable:manager-advance', true) < 0 then perform b360.fail('OVERPAID_MANAGER', 'reimbursements exceed what the manager is owed', '23514'); end if;
  if b360.account_balance(p_next, 'cash', false) < 0 then perform b360.fail('CASH_NEGATIVE', 'cash cannot be negative', '23514'); end if;
  -- Approval threshold: a period that is new in this version may only contain big expenses that a second person approved.
  -- The stricter of the saved and the new threshold counts, so one save cannot remove the threshold and publish.
  v_thr := least(nullif(p_prev #>> '{ext,approvals,minor}', '')::numeric, nullif(p_next #>> '{ext,approvals,minor}', '')::numeric);
  if v_thr is not null then
    select e ->> 'id' into v_bad from jsonb_array_elements(coalesce(p_next -> 'expenses', '[]'::jsonb)) x(e)
    where x.e ->> 'status' = 'published'
      and (x.e ->> 'amountMinor')::numeric >= v_thr
      and not exists (select 1 from jsonb_array_elements(coalesce(p_prev -> 'expenses', '[]'::jsonb)) o(e) where o.e ->> 'id' = x.e ->> 'id' and o.e ->> 'status' = 'published')
      and x.e ->> 'sharedRef' is null
      and (x.e -> 'approval' is null or (x.e #>> '{approval,by}') is null or (x.e #>> '{approval,by}') = coalesce(x.e ->> 'draftedBy', ''))
    limit 1;
    if v_bad is not null then perform b360.fail('APPROVAL_REQUIRED', 'expense ' || v_bad || ' is at or above the approval threshold and has no approval by a second person', '23514'); end if;
  end if;
end $$;
revoke execute on function b360.check_treasury(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function b360.account_balance(jsonb, text, boolean) from public, anon, authenticated;

-- Who did it. The client writes names into the snapshot, so a new draft, approval, payment out or account change must carry the signed-in user.
-- Without this check one person could type a colleague's id as the approver.
create or replace function b360.check_actors(p_prev jsonb, p_next jsonb) returns void language plpgsql stable set search_path = '' as $$
declare
  v_uid text := auth.uid()::text; v_thr boolean; r record;
begin
  p_prev := coalesce(p_prev, '{}'::jsonb);
  v_thr := coalesce(nullif(p_next #>> '{ext,approvals,minor}', ''), nullif(p_prev #>> '{ext,approvals,minor}', '')) is not null;
  for r in
    select n.e as nxt, (select o.e from jsonb_array_elements(coalesce(p_prev -> 'expenses', '[]'::jsonb)) o(e) where o.e ->> 'id' = n.e ->> 'id') as old
    from jsonb_array_elements(coalesce(p_next -> 'expenses', '[]'::jsonb)) n(e)
  loop
    if r.old is null then
      if (r.nxt ->> 'draftedBy' is null and v_thr) or r.nxt ->> 'draftedBy' <> v_uid then perform b360.fail('ACTOR_MISMATCH', 'a new expense must name the signed-in user as its author'); end if;
    elsif r.old ->> 'draftedBy' is distinct from r.nxt ->> 'draftedBy' then
      perform b360.fail('ACTOR_MISMATCH', 'the author of an expense cannot change');
    end if;
    if r.nxt -> 'approval' is distinct from r.old -> 'approval' then
      if r.old -> 'approval' is not null or r.nxt #>> '{approval,by}' is distinct from v_uid then perform b360.fail('ACTOR_MISMATCH', 'an approval must be given by the signed-in user and cannot change later'); end if;
    end if;
    if r.old -> 'approval' is not null and r.old -> 'amountMinor' is distinct from r.nxt -> 'amountMinor' then
      perform b360.fail('ACTOR_MISMATCH', 'an approved amount cannot change');
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_next -> 'disbursements', '[]'::jsonb)) with ordinality d(e, i)
    where d.i > jsonb_array_length(coalesce(p_prev -> 'disbursements', '[]'::jsonb)) and d.e ->> 'by' is distinct from v_uid
  ) then perform b360.fail('ACTOR_MISMATCH', 'a payment out must name the signed-in user'); end if;
  -- Bank account: the list only grows, and every change after the first account needs a second person.
  perform b360.require_prefix('bank accounts', p_prev #> '{ext,onboarding,accounts}', coalesce(p_next #> '{ext,onboarding,accounts}', '[]'::jsonb));
  for r in
    select a.e as nxt, a.i as i from jsonb_array_elements(coalesce(p_next #> '{ext,onboarding,accounts}', '[]'::jsonb)) with ordinality a(e, i)
    where a.i > jsonb_array_length(coalesce(p_prev #> '{ext,onboarding,accounts}', '[]'::jsonb))
  loop
    if r.i = 1 then
      if r.nxt ->> 'requestedBy' is distinct from v_uid then perform b360.fail('ACTOR_MISMATCH', 'the first account must name the signed-in user'); end if;
    elsif r.nxt ->> 'approvedBy' is distinct from v_uid or r.nxt ->> 'requestedBy' is not distinct from v_uid
       or p_prev #>> '{ext,onboarding,pending,iban}' is distinct from r.nxt ->> 'iban' or p_prev #>> '{ext,onboarding,pending,requestedBy}' is distinct from r.nxt ->> 'requestedBy' then
      perform b360.fail('APPROVAL_REQUIRED', 'a new bank account needs a saved request and the approval of another person', '23514');
    end if;
  end loop;
  if jsonb_typeof(p_next #> '{ext,onboarding,pending}') = 'object' and p_next #> '{ext,onboarding,pending}' is distinct from p_prev #> '{ext,onboarding,pending}'
     and p_next #>> '{ext,onboarding,pending,requestedBy}' is distinct from v_uid then
    perform b360.fail('ACTOR_MISMATCH', 'an account change must name the signed-in user');
  end if;
end $$;
revoke execute on function b360.check_actors(jsonb, jsonb) from public, anon, authenticated;

-- Financial reconciliation on the server: the ledger must equal the documents behind it. Returns the list of differences.
create or replace function b360.reconcile_snapshot(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v jsonb := '[]'::jsonb; r record;
begin
  for r in
    with pay as (select e from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x(e)
                 where not exists (select 1 from jsonb_array_elements(coalesce(p -> 'reversals', '[]'::jsonb)) z(e) where z.e ->> 'kind' = 'payment' and z.e ->> 'targetId' = x.e ->> 'id')),
    applied as (select a ->> 'chargeId' as id, sum((a ->> 'amountMinor')::numeric) as amt from pay, jsonb_array_elements(pay.e -> 'allocations') a group by 1),
    ch as (select c.e ->> 'unit' as unit, sum((c.e ->> 'amountMinor')::numeric - coalesce(ap.amt, 0)) as amt
           from jsonb_array_elements(coalesce(p -> 'charges', '[]'::jsonb)) c(e) left join applied ap on ap.id = c.e ->> 'id'
           where not exists (select 1 from jsonb_array_elements(coalesce(p -> 'reversals', '[]'::jsonb)) z(e) where z.e ->> 'kind' = 'charge' and z.e ->> 'targetId' = c.e ->> 'id') group by 1),
    led as (select l.x ->> 'account' as acc, sum((l.x ->> 'debit')::numeric - (l.x ->> 'credit')::numeric) as amt
            from jsonb_array_elements(coalesce(p -> 'journals', '[]'::jsonb)) j(e), jsonb_array_elements(j.e -> 'lines') l(x) group by 1),
    ref as (select e from jsonb_array_elements(coalesce(p -> 'refunds', '[]'::jsonb)) x(e)),
    dis as (select e from jsonb_array_elements(coalesce(p -> 'disbursements', '[]'::jsonb)) x(e)),
    stl as (select coalesce(sum((e ->> 'amountMinor')::numeric), 0) as amt from jsonb_array_elements(coalesce(p -> 'settlements', '[]'::jsonb)) x(e)),
    want as (
      select 'ar:' || unit as acc, amt from ch
      union all select 'credit:' || u, -sum(a) from (
        select e ->> 'unit' as u, case when e ->> 'method' = 'credit' then -(e ->> 'amountMinor')::numeric else (e ->> 'unappliedMinor')::numeric end as a from pay
        union all select e ->> 'unit', -(e ->> 'amountMinor')::numeric from ref) q group by u
      union all select m.acc, coalesce((select sum((e ->> 'amountMinor')::numeric) from pay where e ->> 'method' = m.acc), 0)
        - coalesce((select sum((e ->> 'amountMinor')::numeric) from ref where e ->> 'method' = m.acc), 0)
        - coalesce((select sum((e ->> 'amountMinor')::numeric) from dis where e ->> 'source' = m.acc), 0)
        + case when m.acc = 'bank' then (select amt from stl) else 0 end from (values ('bank'), ('cash')) m(acc)
      union all select 'provider:clearing', coalesce((select sum((e ->> 'amountMinor')::numeric) from pay where e ->> 'method' = 'provider'), 0) - (select amt from stl)
    )
    select coalesce(w.acc, l.acc) as acc, coalesce(w.amt, 0) as documents, coalesce(l.amt, 0) as ledger
    from want w full join (select * from led where acc ~ '^(ar:|credit:|bank$|cash$|provider:clearing$)') l on l.acc = w.acc
    where coalesce(w.amt, 0) <> coalesce(l.amt, 0) order by 1
  loop
    v := v || jsonb_build_object('account', r.acc, 'documentsMinor', r.documents, 'ledgerMinor', r.ledger);
  end loop;
  return v;
end $$;
revoke execute on function b360.reconcile_snapshot(jsonb) from public, anon, authenticated;

-- For readers of a building: the reconciliation of the saved version, computed by the database.
create or replace function b360.reconcile_book(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_snap jsonb; v_ver int; v_diff jsonb;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.has_role(p_org, p_building, b360.read_roles()) then perform b360.fail('FORBIDDEN', 'no role that may read this ledger'); end if;
  select v.snapshot, v.version into v_snap, v_ver from b360.book_versions v where v.org_id = p_org and v.building_id = p_building order by v.version desc limit 1;
  if v_snap is null then return jsonb_build_object('version', 0, 'ok', true, 'differences', '[]'::jsonb); end if;
  v_diff := b360.reconcile_snapshot(v_snap);
  return jsonb_build_object('version', v_ver, 'ok', jsonb_array_length(v_diff) = 0, 'differences', v_diff,
    'journals', jsonb_array_length(v_snap -> 'journals'), 'payments', jsonb_array_length(coalesce(v_snap -> 'payments', '[]'::jsonb)));
end $$;
revoke execute on function b360.reconcile_book(uuid, text) from public, anon;
grant execute on function b360.reconcile_book(uuid, text) to authenticated;

create or replace function b360.check_snapshot(p_org uuid, p_building text, p_prev jsonb, p_next jsonb) returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_bad int;
begin
  perform b360.require_active_org(p_org);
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
  perform b360.check_treasury(p_prev, p_next);
  perform b360.check_actors(p_prev, p_next);
  -- A real client snapshot always has charges. Its ledger must agree with its documents.
  if p_next ? 'charges' and jsonb_array_length(b360.reconcile_snapshot(p_next)) > 0 then
    perform b360.fail('LEDGER_MISMATCH', 'the ledger does not agree with the charges, payments and payments out: ' || left(b360.reconcile_snapshot(p_next)::text, 300), '23514');
  end if;
  perform b360.check_shared(p_org, p_building, p_prev, p_next);
  perform b360.check_structure(p_org, p_building, p_prev, p_next);
end $$;
revoke execute on function b360.check_snapshot(uuid, text, jsonb, jsonb) from public, anon, authenticated;
