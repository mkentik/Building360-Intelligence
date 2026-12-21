-- Building360 Intelligence V4.0 RC3. Organisation administration.
-- Creating an organisation is an operator action (service role or SQL editor). It is NOT callable by any signed-in user.

create function b360.bootstrap_org(p_name text, p_first_admin uuid) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  insert into b360.orgs(name) values (p_name) returning id into v_org;
  insert into b360.memberships(org_id, building_id, user_id, role, created_by) values (v_org, null, p_first_admin, 'org_admin', null);
  insert into b360.server_audit(org_id, actor, action, detail) values (v_org, null, 'org.bootstrap', jsonb_build_object('firstAdmin', p_first_admin));
  return v_org;
end $$;
revoke execute on function b360.bootstrap_org(text, uuid) from public, anon, authenticated; -- operators only

create function b360.create_building(p_org uuid, p_id text, p_name text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  insert into b360.buildings(org_id, id, name) values (p_org, p_id, p_name);
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_id, auth.uid(), 'building.create', jsonb_build_object('name', p_name));
end $$;
grant execute on function b360.create_building(uuid, text, text) to authenticated;

create function b360.grant_membership(p_org uuid, p_building text, p_user uuid, p_role text, p_unit text default null, p_valid_from date default current_date, p_valid_to date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  if p_role = 'platform_ops' then perform b360.fail('FORBIDDEN', 'platform operators cannot be granted through the API'); end if;
  if not exists (select 1 from auth.users u where u.id = p_user) then perform b360.fail('NOT_FOUND', 'unknown user', '02000'); end if;
  if p_building is not null and not exists (select 1 from b360.buildings b where b.org_id = p_org and b.id = p_building) then perform b360.fail('NOT_FOUND', 'unknown building', '02000'); end if;
  insert into b360.memberships(org_id, building_id, user_id, role, unit, valid_from, valid_to, created_by)
    values (p_org, p_building, p_user, p_role, p_unit, coalesce(p_valid_from, current_date), p_valid_to, auth.uid())
    returning id into v_id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail)
    values (p_org, p_building, auth.uid(), 'membership.grant', jsonb_build_object('membership', v_id, 'user', p_user, 'role', p_role, 'unit', p_unit));
  return v_id;
end $$;
grant execute on function b360.grant_membership(uuid, text, uuid, text, text, date, date) to authenticated;

-- Ends a membership now (revoked_at). The row stays for the audit trail. History is kept. The last organisation administrator cannot be removed (no lock-out).
create function b360.revoke_membership(p_org uuid, p_membership uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_m b360.memberships; v_admins int;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'organisation administrator with two-step sign-in required'); end if;
  select * into v_m from b360.memberships m where m.id = p_membership and m.org_id = p_org for update;
  if not found then perform b360.fail('NOT_FOUND', 'unknown membership', '02000'); end if;
  if v_m.role = 'org_admin' then
    select count(*) into v_admins from b360.memberships m
      where m.org_id = p_org and m.role = 'org_admin' and m.id <> p_membership and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date);
    if v_admins = 0 then perform b360.fail('LAST_ADMIN', 'an organisation needs at least one administrator', '23514'); end if;
  end if;
  update b360.memberships set revoked_at = now() where id = p_membership;
  insert into b360.server_audit(org_id, building_id, actor, action, detail)
    values (p_org, v_m.building_id, auth.uid(), 'membership.revoke', jsonb_build_object('membership', p_membership, 'user', v_m.user_id, 'role', v_m.role));
end $$;
grant execute on function b360.revoke_membership(uuid, uuid) to authenticated;

-- Functions are executable by PUBLIC unless revoked. Close them again; the grants above re-open only what clients need.
revoke execute on all functions in schema b360 from public, anon;
