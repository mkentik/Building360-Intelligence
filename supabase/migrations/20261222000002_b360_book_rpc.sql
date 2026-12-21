-- Building360 Intelligence V4.0 RC3. Reading and committing the building book.
-- Roles and tenant checks are enforced here, on the server. The browser cannot grant itself access.
-- Limits of this design are written in docs/SECURITY_AUDIT_RC3.md (the allocation and approval rules still run in the client core).

-- Which roles may read and write the building book through the API.
-- Residents, contractors and committee voters are NOT in either list: the full ledger would show other residents' debt.
create function b360.read_roles() returns text[] language sql immutable set search_path = '' as $$ select array['org_admin','manager','deputy','treasurer','auditor'] $$;
create function b360.write_roles() returns text[] language sql immutable set search_path = '' as $$ select array['org_admin','manager','deputy','treasurer'] $$;
grant execute on function b360.read_roles() to authenticated;
grant execute on function b360.write_roles() to authenticated;

create function b360.fail(p_code text, p_message text, p_state text default '42501') returns void language plpgsql set search_path = '' as $$
begin
  raise exception '%', p_code || ': ' || p_message using errcode = p_state;
end $$;

-- The earlier entries of an append-only array must be unchanged in the new version.
create function b360.require_prefix(p_name text, p_prev jsonb, p_next jsonb) returns void language plpgsql stable set search_path = '' as $$
begin
  if jsonb_typeof(p_prev) is distinct from 'array' then return; end if;
  if jsonb_array_length(p_next) < jsonb_array_length(p_prev) then perform b360.fail('HISTORY_REWRITTEN', p_name || ' lost entries', '23514'); end if;
  if exists (
    select 1 from jsonb_array_elements(p_prev) with ordinality a(e, i)
    join jsonb_array_elements(p_next) with ordinality b(e, i) using (i)
    where a.e is distinct from b.e) then
    perform b360.fail('HISTORY_REWRITTEN', p_name || ' entries were changed', '23514');
  end if;
end $$;
revoke execute on function b360.require_prefix(text, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Snapshot invariants. The server does not trust the client: it refuses a snapshot that breaks the financial record.
-- ---------------------------------------------------------------------------------------------------------------
create function b360.check_snapshot(p_org uuid, p_building text, p_prev jsonb, p_next jsonb) returns void language plpgsql stable security definer set search_path = '' as $$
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
  -- Each journal balances, in whole minor units, with no negative amount.
  select count(*) into v_bad
  from jsonb_array_elements(p_next -> 'journals') j(e)
  where jsonb_typeof(j.e -> 'lines') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(j.e -> 'lines') l(x) where (l.x ->> 'debit') !~ '^[0-9]{1,15}$' or (l.x ->> 'credit') !~ '^[0-9]{1,15}$')
     or (select coalesce(sum(((l.x ->> 'debit'))::numeric), 0) from jsonb_array_elements(j.e -> 'lines') l(x))
        <> (select coalesce(sum(((l.x ->> 'credit'))::numeric), 0) from jsonb_array_elements(j.e -> 'lines') l(x));
  if v_bad > 0 then perform b360.fail('JOURNAL_UNBALANCED', v_bad || ' journal(s) do not balance', '23514'); end if;
  -- History is append-only: every earlier journal and audit entry must be byte for byte the same.
  if p_prev is not null then
    perform b360.require_prefix('journals', p_prev -> 'journals', p_next -> 'journals');
    perform b360.require_prefix('audit', p_prev -> 'audit', p_next -> 'audit');
  end if;
end $$;
revoke execute on function b360.check_snapshot(uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- What the signed-in user may do. The client uses this to build its screens: it is information, not authority.
-- ---------------------------------------------------------------------------------------------------------------
create function b360.my_access() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  return jsonb_build_object(
    'userId', auth.uid(),
    'aal', coalesce(auth.jwt() ->> 'aal', 'aal1'),
    'memberships', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'orgId', m.org_id, 'buildingId', m.building_id, 'role', m.role, 'unit', m.unit,
        'validFrom', m.valid_from, 'validTo', m.valid_to,
        'buildingName', (select b.name from b360.buildings b where b.org_id = m.org_id and b.id = m.building_id))
        order by m.org_id, m.building_id nulls first, m.role)
      from b360.memberships m
      where m.user_id = auth.uid() and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date)), '[]'::jsonb),
    'buildings', coalesce((
      select jsonb_agg(jsonb_build_object('orgId', b.org_id, 'buildingId', b.id, 'name', b.name) order by b.org_id, b.id)
      from b360.buildings b where cardinality(b360.my_roles(b.org_id, b.id)) > 0), '[]'::jsonb));
end $$;
grant execute on function b360.my_access() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Read the book. The roles come from the server table, never from the stored snapshot.
-- ---------------------------------------------------------------------------------------------------------------
create function b360.load_book(p_org uuid, p_building text, p_version integer default null) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_row b360.book_versions;
  v_members jsonb;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not b360.has_role(p_org, p_building, b360.read_roles()) then perform b360.fail('FORBIDDEN', 'no role that may read this building'); end if;
  select * into v_row from b360.book_versions v
    where v.org_id = p_org and v.building_id = p_building and (p_version is null or v.version = p_version)
    order by v.version desc limit 1;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', m.id::text, 'userId', m.user_id::text, 'orgId', m.org_id::text, 'buildingId', p_building, 'role', m.role,
      'unit', m.unit, 'validFrom', m.valid_from::text, 'validTo', m.valid_to::text)) order by m.created_at, m.id), '[]'::jsonb)
    into v_members
    from b360.memberships m
    where m.org_id = p_org and m.revoked_at is null and (m.building_id is null or m.building_id = p_building)
      and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date);
  if v_row.version is null then
    return jsonb_build_object('version', 0, 'sha256', null, 'snapshot', null, 'memberships', v_members);
  end if;
  return jsonb_build_object('version', v_row.version, 'sha256', v_row.sha256, 'snapshot', v_row.snapshot, 'memberships', v_members);
end $$;
grant execute on function b360.load_book(uuid, text, integer) to authenticated;

-- Cheap change check for other devices: the newest version number and hash only (no snapshot).
create function b360.book_head(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_row record;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not b360.has_role(p_org, p_building, b360.read_roles()) then perform b360.fail('FORBIDDEN', 'no role that may read this building'); end if;
  select v.version, v.sha256 into v_row from b360.book_versions v where v.org_id = p_org and v.building_id = p_building order by v.version desc limit 1;
  return jsonb_build_object('version', coalesce(v_row.version, 0), 'sha256', v_row.sha256);
end $$;
grant execute on function b360.book_head(uuid, text) to authenticated;

create function b360.list_versions(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.has_role(p_org, p_building, b360.read_roles()) then perform b360.fail('FORBIDDEN', 'no role that may read this building'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('version', v.version, 'sha256', v.sha256, 'committedAt', v.committed_at, 'committedBy', v.committed_by) order by v.version desc)
    from b360.book_versions v where v.org_id = p_org and v.building_id = p_building), '[]'::jsonb);
end $$;
grant execute on function b360.list_versions(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Commit a new version. Optimistic concurrency: the caller names the version it started from.
-- Restoring an old version is a new commit of that content: nothing is ever overwritten.
-- ---------------------------------------------------------------------------------------------------------------
create function b360.commit_book(p_org uuid, p_building text, p_expected integer, p_snapshot jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_latest int;
  v_prev jsonb;
  v_clean jsonb;
  v_hash text;
  v_new int;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not b360.has_role(p_org, p_building, b360.write_roles()) then
    -- An error would roll back an audit row written here, so a member of this organisation gets a normal result
    -- {denied: true} (the client must treat it as a failure). Outsiders get an error and write nothing (no audit spam).
    if b360.is_member(p_org) then
      insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, auth.uid(), 'commit.denied', jsonb_build_object('roles', b360.my_roles(p_org, p_building)));
      return jsonb_build_object('denied', true, 'code', 'FORBIDDEN');
    end if;
    perform b360.fail('FORBIDDEN', 'no role that may change this building');
  end if;
  -- Serialise writers of this building.
  perform 1 from b360.buildings b where b.org_id = p_org and b.id = p_building for update;
  if not found then perform b360.fail('NOT_FOUND', 'unknown building', '02000'); end if;
  select coalesce(max(v.version), 0) into v_latest from b360.book_versions v where v.org_id = p_org and v.building_id = p_building;
  if p_expected is distinct from v_latest then perform b360.fail('VERSION_CONFLICT', 'the building changed: expected ' || coalesce(p_expected::text, 'null') || ', latest ' || v_latest, '40001'); end if;
  select v.snapshot into v_prev from b360.book_versions v where v.org_id = p_org and v.building_id = p_building and v.version = v_latest;
  perform b360.check_snapshot(p_org, p_building, v_prev, p_snapshot);
  v_clean := p_snapshot - 'memberships';
  v_hash := encode(sha256(convert_to(v_clean::text, 'UTF8')), 'hex');
  v_new := v_latest + 1;
  insert into b360.book_versions(org_id, building_id, version, snapshot, sha256, committed_by) values (p_org, p_building, v_new, v_clean, v_hash, auth.uid());
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, auth.uid(), 'commit', jsonb_build_object('version', v_new, 'sha256', v_hash));
  return jsonb_build_object('version', v_new, 'sha256', v_hash);
end $$;
grant execute on function b360.commit_book(uuid, text, integer, jsonb) to authenticated;

-- Functions are executable by PUBLIC unless revoked. Close them again; the grants above re-open only what clients need.
revoke execute on all functions in schema b360 from public, anon;
