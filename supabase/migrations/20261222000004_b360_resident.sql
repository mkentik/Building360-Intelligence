-- Building360 Intelligence V4.0 RC3. Resident side: private messages and published statements.
-- Residents never read the building ledger. They read (a) messages addressed to the building or to their own unit and
-- (b) statements that management published for their own unit. Isolation is enforced here, by the server.
-- Limit (see docs/SECURITY_AUDIT_RC3.md): a published statement is computed by the management client and stored as is. The server
-- checks who may publish and who may read it. It does not recompute the amounts.

create table b360.messages (
  id          bigint generated always as identity primary key,
  org_id      uuid not null,
  building_id text not null,
  unit        text,                                   -- null: announcement to the whole building (management only)
  author      uuid not null,
  author_role text not null,
  body        text not null check (char_length(body) between 1 and 4000),
  created_at  timestamptz not null default now(),
  foreign key (org_id, building_id) references b360.buildings (org_id, id)
);
create index messages_scope on b360.messages (org_id, building_id, id);

create table b360.statements (
  id          bigint generated always as identity primary key,
  org_id      uuid not null,
  building_id text not null,
  unit        text not null,
  period      text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  payload     jsonb not null,                         -- numbers in integer minor units, produced by the management client
  published_by uuid not null,
  created_at  timestamptz not null default now(),
  foreign key (org_id, building_id) references b360.buildings (org_id, id)
);
create index statements_scope on b360.statements (org_id, building_id, unit, period, id desc);

alter table b360.messages enable row level security;   alter table b360.messages force row level security;
alter table b360.statements enable row level security; alter table b360.statements force row level security;
-- No policy and no table privilege for clients: every access goes through the functions below.
revoke all on b360.messages, b360.statements from public, anon, authenticated;
create trigger messages_append_only before update or delete on b360.messages for each row execute function b360.refuse_change();
create trigger messages_no_truncate before truncate on b360.messages for each statement execute function b360.refuse_change();
create trigger statements_append_only before update or delete on b360.statements for each row execute function b360.refuse_change();
create trigger statements_no_truncate before truncate on b360.statements for each statement execute function b360.refuse_change();

-- Units the caller holds as owner or tenant right now.
create function b360.my_units(p_org uuid, p_building text) returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct m.unit), '{}'::text[]) from b360.memberships m
  where m.user_id = auth.uid() and m.org_id = p_org and m.building_id = p_building and m.role in ('owner', 'tenant') and m.unit is not null
    and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date)
$$;

-- Post a message. Management (write roles) may address the building (unit null) or any unit. A resident may write only to management of their own unit.
create function b360.post_message(p_org uuid, p_building text, p_unit text, p_body text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_role text; v_id bigint; v_roles text[]; v_units text[];
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if p_body is null or char_length(btrim(p_body)) = 0 or char_length(p_body) > 4000 then perform b360.fail('BAD_INPUT', 'a message has 1 to 4000 characters', '22023'); end if;
  v_roles := b360.my_roles(p_org, p_building);
  v_units := b360.my_units(p_org, p_building);
  if v_roles && b360.write_roles() then
    select r into v_role from unnest(v_roles) r where r = any (b360.write_roles()) order by r limit 1;
    if p_unit is not null and not exists (select 1 from b360.memberships m where m.org_id = p_org and m.building_id = p_building and m.unit = p_unit) then
      perform b360.fail('NOT_FOUND', 'unknown unit', '02000');
    end if;
  elsif cardinality(v_units) > 0 then
    if p_unit is null or not (p_unit = any (v_units)) then perform b360.fail('FORBIDDEN', 'residents may write only about their own unit'); end if;
    select r into v_role from unnest(v_roles) r where r in ('owner', 'tenant') order by r limit 1;
  else
    perform b360.fail('FORBIDDEN', 'no role that may post here');
  end if;
  insert into b360.messages(org_id, building_id, unit, author, author_role, body) values (p_org, p_building, p_unit, auth.uid(), v_role, p_body) returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;
grant execute on function b360.post_message(uuid, text, text, text) to authenticated;

-- Read messages after p_after (0 for all). Management reads everything of the building. A resident reads announcements and their own unit's thread, nothing else.
create function b360.list_messages(p_org uuid, p_building text, p_after bigint default 0) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_roles text[]; v_units text[];
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  v_roles := b360.my_roles(p_org, p_building);
  v_units := b360.my_units(p_org, p_building);
  if not (v_roles && b360.read_roles()) and cardinality(v_units) = 0 then perform b360.fail('FORBIDDEN', 'no role that may read messages here'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'unit', x.unit, 'author', x.author, 'authorRole', x.author_role, 'body', x.body, 'at', x.created_at) order by x.id)
    from (select * from b360.messages m
          where m.org_id = p_org and m.building_id = p_building and m.id > coalesce(p_after, 0)
            and ((v_roles && b360.read_roles()) or m.unit is null or m.unit = any (v_units))
          order by m.id desc limit 500) x), '[]'::jsonb);
end $$;
grant execute on function b360.list_messages(uuid, text, bigint) to authenticated;

-- Management publishes the statement of one unit and period. Newer rows supersede older ones; old rows stay.
create function b360.publish_statement(p_org uuid, p_building text, p_unit text, p_period text, p_payload jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not b360.has_role(p_org, p_building, b360.write_roles()) then perform b360.fail('FORBIDDEN', 'no role that may publish statements'); end if;
  if jsonb_typeof(p_payload) is distinct from 'object' or pg_column_size(p_payload) > 65536 then perform b360.fail('BAD_INPUT', 'a statement is an object of at most 64 KiB', '22023'); end if;
  if p_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then perform b360.fail('BAD_INPUT', 'period must be YYYY-MM', '22023'); end if;
  if not exists (select 1 from b360.memberships m where m.org_id = p_org and m.building_id = p_building and m.unit = p_unit) then perform b360.fail('NOT_FOUND', 'unknown unit', '02000'); end if;
  insert into b360.statements(org_id, building_id, unit, period, payload, published_by) values (p_org, p_building, p_unit, p_period, p_payload, auth.uid()) returning id into v_id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, auth.uid(), 'statement.publish', jsonb_build_object('unit', p_unit, 'period', p_period, 'id', v_id));
  return jsonb_build_object('id', v_id);
end $$;
grant execute on function b360.publish_statement(uuid, text, text, text, jsonb) to authenticated;

-- A resident reads the newest published statement per period of their own unit(s) only.
create function b360.my_statements(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_units text[];
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  v_units := b360.my_units(p_org, p_building);
  if cardinality(v_units) = 0 then perform b360.fail('FORBIDDEN', 'no unit of yours in this building'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('unit', s.unit, 'period', s.period, 'payload', s.payload, 'publishedAt', s.created_at) order by s.period desc, s.unit)
    from (select distinct on (st.unit, st.period) st.* from b360.statements st
          where st.org_id = p_org and st.building_id = p_building and st.unit = any (v_units)
          order by st.unit, st.period, st.id desc) s), '[]'::jsonb);
end $$;
grant execute on function b360.my_statements(uuid, text) to authenticated;

revoke execute on all functions in schema b360 from public, anon;
