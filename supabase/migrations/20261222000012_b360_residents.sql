-- Residents: payment declarations and onboarding invitations.
-- A declaration is a resident's statement "I paid". It never changes the ledger. Management records the payment in the book as always,
-- and may then confirm the declaration; the server checks that this payment exists.

create table b360.payment_declarations (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, building_id text not null, unit text not null, declared_by uuid not null references auth.users (id) on delete cascade,
  amount_minor bigint not null check (amount_minor between 1 and 100000000), paid_on date not null, method text not null check (method in ('bank', 'cash', 'other')),
  reference text check (char_length(reference) between 1 and 60), client_key uuid not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected', 'withdrawn')), payment_id text, note text check (char_length(note) between 1 and 300),
  decided_by uuid, decided_at timestamptz, created_at timestamptz not null default now(),
  foreign key (org_id, building_id) references b360.buildings (org_id, id), unique (declared_by, client_key), check ((status = 'confirmed') = (payment_id is not null))
);
create unique index payment_declarations_payment on b360.payment_declarations (org_id, building_id, payment_id) where payment_id is not null;
create index payment_declarations_building on b360.payment_declarations (org_id, building_id, created_at desc);
create table b360.invitations (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, building_id text not null, role text not null check (role in ('manager', 'deputy', 'treasurer', 'auditor', 'owner', 'tenant', 'contractor', 'committee_voter')),
  unit text, email text not null check (email = lower(email) and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' and char_length(email) <= 254), code_hash text not null unique,
  created_by uuid not null, created_at timestamptz not null default now(), expires_at timestamptz not null, used_by uuid, used_at timestamptz, revoked_at timestamptz,
  foreign key (org_id, building_id) references b360.buildings (org_id, id), check ((role in ('owner', 'tenant')) = (unit is not null))
);
create index invitations_building on b360.invitations (org_id, building_id, created_at desc);
do $$ declare x text; begin
  foreach x in array array['payment_declarations', 'invitations'] loop
    execute format('alter table b360.%I enable row level security', x); execute format('alter table b360.%I force row level security', x);
    execute format('revoke all on b360.%I from public, anon, authenticated', x);
  end loop;
end $$;

-- ---------- payment declarations ----------
create function b360.declaration_json(d b360.payment_declarations) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', d.id, 'unit', d.unit, 'amountMinor', d.amount_minor, 'paidOn', d.paid_on, 'method', d.method, 'reference', d.reference, 'status', d.status, 'paymentId', d.payment_id, 'note', d.note, 'at', d.created_at, 'decidedAt', d.decided_at)
$$;
create function b360.declaration_add(p_org uuid, p_building text, p_unit text, p_amount bigint, p_paid_on date, p_method text, p_reference text, p_key uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); d b360.payment_declarations; u uuid; v_ref text := nullif(btrim(p_reference), '');
begin
  if p_unit is null or not (p_unit = any (b360.my_units(p_org, p_building))) then perform b360.fail('FORBIDDEN', 'only for your own unit'); end if;
  if p_key is null or p_amount is null or p_amount not between 1 and 100000000 or p_paid_on is null or p_paid_on not between current_date - 400 and current_date + 1 or p_method is null or p_method not in ('bank', 'cash', 'other') or char_length(v_ref) > 60 then
    perform b360.fail('BAD_INPUT', 'amount, date and method are required', '22023'); end if;
  -- An account or card number does not belong here. Management does not need it to find a transfer.
  if regexp_replace(v_ref, '[\s-]', '', 'g') ~* '([a-z]{2}[0-9]{2}[a-z0-9]{11,}|[0-9]{13,})' then perform b360.fail('SENSITIVE_REFERENCE', 'do not write account or card numbers', '22023'); end if;
  perform pg_advisory_xact_lock(hashtextextended('declare:' || me, 0));
  select * into d from b360.payment_declarations where declared_by = me and client_key = p_key;
  if d.id is not null then return b360.declaration_json(d); end if; -- a retry after a lost answer
  if (select count(*) from b360.payment_declarations where declared_by = me and status = 'pending') >= 10 then perform b360.fail('RATE_LIMIT', 'at most 10 open declarations', '54000'); end if;
  insert into b360.payment_declarations(org_id, building_id, unit, declared_by, amount_minor, paid_on, method, reference, client_key) values (p_org, p_building, p_unit, me, p_amount, p_paid_on, p_method, v_ref, p_key) returning * into d;
  for u in select b360.users_with(p_org, p_building, b360.write_roles()) loop if u <> me then perform b360.notify_user(u, p_org, p_building, 'approval', jsonb_build_object('declaration', d.id), 'd' || d.id); end if; end loop;
  return b360.declaration_json(d);
end $$;
-- Only the person who declared sees the declaration, not the other residents of the unit (an owner and a tenant do not see each other's payments).
create function b360.declaration_mine(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building);
begin
  return (select coalesce(jsonb_agg(b360.declaration_json(d) order by d.created_at desc), '[]'::jsonb) from (select * from b360.payment_declarations where org_id = p_org and building_id = p_building and declared_by = me order by created_at desc limit 100) d);
end $$;
create function b360.declaration_list(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform b360.connect_gate(p_org, p_building);
  if not b360.has_role(p_org, p_building, b360.read_roles()) then perform b360.fail('FORBIDDEN', 'management only'); end if;
  return (select coalesce(jsonb_agg(b360.declaration_json(d) order by (d.status = 'pending') desc, d.created_at desc), '[]'::jsonb) from (select * from b360.payment_declarations where org_id = p_org and building_id = p_building and status <> 'withdrawn' order by (status = 'pending') desc, created_at desc limit 300) d);
end $$;
create function b360.declaration_withdraw(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare d b360.payment_declarations;
begin
  select * into d from b360.payment_declarations where id = p_id and declared_by = auth.uid() for update;
  if d.id is null then perform b360.fail('NOT_FOUND', 'unknown declaration', '02000'); end if;
  perform b360.connect_gate(d.org_id, d.building_id);
  if d.status <> 'pending' then perform b360.fail('ALREADY_DECIDED', 'this declaration is decided', '55000'); end if;
  update b360.payment_declarations set status = 'withdrawn', decided_at = now() where id = p_id;
end $$;
create function b360.declaration_decide(p_id uuid, p_confirm boolean, p_payment text, p_note text) returns void language plpgsql security definer set search_path = '' as $$
declare d b360.payment_declarations; s jsonb; v_note text := nullif(btrim(p_note), '');
begin
  select * into d from b360.payment_declarations where id = p_id for update;
  -- The same answer for an unknown id and for another company's id.
  if d.id is null or not b360.has_role(d.org_id, d.building_id, b360.write_roles()) then perform b360.fail('FORBIDDEN', 'management only'); end if;
  if d.status <> 'pending' then perform b360.fail('ALREADY_DECIDED', 'this declaration is decided', '55000'); end if;
  if p_confirm is null or char_length(v_note) > 300 then perform b360.fail('BAD_INPUT', 'a decision is required', '22023'); end if;
  if p_confirm then
    select snapshot into s from b360.book_versions where org_id = d.org_id and building_id = d.building_id order by version desc limit 1;
    if not exists (select 1 from jsonb_array_elements(coalesce(s -> 'payments', '[]')) p where p ->> 'id' = p_payment and p ->> 'unit' = d.unit and (p ->> 'amountMinor')::bigint = d.amount_minor)
      or exists (select 1 from jsonb_array_elements(coalesce(s -> 'reversals', '[]')) r where r ->> 'kind' = 'payment' and r ->> 'targetId' = p_payment) then perform b360.fail('PAYMENT_MISMATCH', 'no recorded payment with this unit and amount', '22023'); end if;
    if exists (select 1 from b360.payment_declarations q where q.org_id = d.org_id and q.building_id = d.building_id and q.payment_id = p_payment) then perform b360.fail('PAYMENT_USED', 'this payment already confirms another declaration', '23505'); end if;
  elsif v_note is null then perform b360.fail('BAD_INPUT', 'a refusal needs a reason', '22023'); end if;
  update b360.payment_declarations set status = case when p_confirm then 'confirmed' else 'rejected' end, payment_id = case when p_confirm then p_payment end, note = v_note, decided_by = auth.uid(), decided_at = now() where id = p_id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (d.org_id, d.building_id, auth.uid(), 'declaration.decide', jsonb_build_object('declaration', d.id, 'confirmed', p_confirm, 'payment', p_payment));
  -- The recorded payment itself already gave a notice. A refusal gives its own.
  if not p_confirm then perform b360.notify_user(d.declared_by, d.org_id, d.building_id, 'payment', jsonb_build_object('declaration', d.id, 'unit', d.unit), 'd' || d.id); end if;
end $$;

-- ---------- invitations ----------
create function b360.invitation_hash(p_code text) returns text language sql immutable set search_path = '' as $$ select encode(sha256(convert_to(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex') $$;
-- Who may invite whom: a company administrator everybody except administrators, a building manager residents, contractors and committee voters.
create function b360.may_invite(p_user uuid, p_org uuid, p_building text, p_role text) returns boolean language sql stable security definer set search_path = '' as $$
  select 'org_admin' = any (r) or ('manager' = any (r) and p_role in ('owner', 'tenant', 'contractor', 'committee_voter')) from (select b360.roles_of(p_user, p_org, p_building) r) q
$$;
create function b360.invitation_create(p_org uuid, p_building text, p_role text, p_unit text, p_email text, p_days int default 7) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); v_code text; v_id uuid; b bytea := sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')); v_mail text := lower(btrim(p_email));
begin
  if not b360.may_invite(me, p_org, p_building, p_role) then perform b360.fail('FORBIDDEN', 'you may not invite a person with this role'); end if;
  if p_role is null or p_role not in ('manager', 'deputy', 'treasurer', 'auditor', 'owner', 'tenant', 'contractor', 'committee_voter') or p_days is null or p_days not between 1 and 30 or v_mail is null or v_mail !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or char_length(v_mail) > 254
    or (p_role in ('owner', 'tenant')) <> (p_unit is not null) then perform b360.fail('BAD_INPUT', 'role, email, 1 to 30 days, and a unit for residents', '22023'); end if;
  if p_unit is not null and not exists (select 1 from jsonb_array_elements((select snapshot -> 'units' from b360.book_versions where org_id = p_org and building_id = p_building order by version desc limit 1)) u where u ->> 'code' = p_unit) then perform b360.fail('NOT_FOUND', 'unknown unit', '02000'); end if;
  perform pg_advisory_xact_lock(hashtextextended('invite:' || p_org, 0));
  if (select count(*) from b360.invitations where org_id = p_org and created_at > now() - interval '1 day') >= 200 then perform b360.fail('RATE_LIMIT', 'at most 200 invitations a day', '54000'); end if;
  -- A new code for the same person and place replaces the old one.
  update b360.invitations set revoked_at = now() where org_id = p_org and building_id = p_building and email = v_mail and role = p_role and unit is not distinct from p_unit and used_at is null and revoked_at is null;
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', get_byte(b, i) % 32 + 1, 1) || case when i % 5 = 4 and i < 19 then '-' else '' end, '' order by i) into v_code from generate_series(0, 19) i; -- 100 random bits
  insert into b360.invitations(org_id, building_id, role, unit, email, code_hash, created_by, expires_at) values (p_org, p_building, p_role, p_unit, v_mail, b360.invitation_hash(v_code), me, now() + make_interval(days => p_days)) returning id into v_id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, me, 'invitation.create', jsonb_build_object('invitation', v_id, 'role', p_role, 'unit', p_unit));
  return jsonb_build_object('id', v_id, 'code', v_code); -- shown once; only the hash is stored
end $$;
create function b360.invitation_list(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building);
begin
  if not b360.may_invite(me, p_org, p_building, 'owner') then perform b360.fail('FORBIDDEN', 'company administrator or building manager'); end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'role', role, 'unit', unit, 'email', email, 'at', created_at, 'expiresAt', expires_at, 'status', case when used_at is not null then 'used' when revoked_at is not null then 'revoked' when expires_at <= now() then 'expired' else 'open' end) order by created_at desc), '[]'::jsonb)
    from (select * from b360.invitations where org_id = p_org and building_id = p_building order by created_at desc limit 200) q);
end $$;
create function b360.invitation_revoke(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare i b360.invitations;
begin
  select * into i from b360.invitations where id = p_id for update;
  if i.id is null or not b360.is_aal2() or auth.uid() is null or not b360.may_invite(auth.uid(), i.org_id, i.building_id, i.role) then perform b360.fail('FORBIDDEN', 'you may not withdraw this invitation'); end if;
  if i.used_at is not null then perform b360.fail('ALREADY_DECIDED', 'the invitation is used; end the membership instead', '55000'); end if;
  update b360.invitations set revoked_at = coalesce(revoked_at, now()) where id = p_id;
end $$;
-- One answer for every reason (wrong code, other email, used, withdrawn, expired, the inviter lost the right), so nothing can be learned from it.
create function b360.invitation_find(p_code text, p_email text) returns uuid language sql stable security definer set search_path = '' as $$
  select i.id from b360.invitations i where i.code_hash = b360.invitation_hash(p_code) and i.email = lower(btrim(p_email)) and i.used_at is null and i.revoked_at is null and i.expires_at > now() and b360.may_invite(i.created_by, i.org_id, i.building_id, i.role)
$$;
-- The access is given only after the second sign-in step, to the account with the invited email.
create function b360.invitation_accept(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare i b360.invitations; me uuid := auth.uid(); v uuid;
begin
  if me is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  select * into i from b360.invitations where id = b360.invitation_find(p_code, (select email from auth.users where id = me)) for update;
  if i.id is null or i.used_at is not null or i.revoked_at is not null then perform b360.fail('INVITE_INVALID', 'the invitation is not valid', '22023'); end if;
  select id into v from b360.memberships m where m.org_id = i.org_id and m.building_id = i.building_id and m.user_id = me and m.role = i.role and m.unit is not distinct from i.unit and m.revoked_at is null and (m.valid_to is null or m.valid_to > current_date);
  if v is null then
    insert into b360.memberships(org_id, building_id, user_id, role, unit, created_by) values (i.org_id, i.building_id, me, i.role, i.unit, i.created_by) on conflict do nothing returning id into v;
    if v is null then update b360.memberships m set revoked_at = null, created_by = i.created_by where m.org_id = i.org_id and m.building_id = i.building_id and m.user_id = me and m.role = i.role and m.unit is not distinct from i.unit and m.valid_from = current_date returning id into v; end if;
  end if;
  update b360.invitations set used_by = me, used_at = now() where id = i.id;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (i.org_id, i.building_id, me, 'invitation.accept', jsonb_build_object('invitation', i.id, 'membership', v, 'role', i.role, 'unit', i.unit));
  return jsonb_build_object('orgId', i.org_id, 'buildingId', i.building_id, 'role', i.role, 'unit', i.unit);
end $$;

revoke execute on all functions in schema b360 from public, anon;
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'b360'::regnamespace and p.proname in ('declaration_add', 'declaration_mine', 'declaration_list', 'declaration_withdraw', 'declaration_decide', 'invitation_create', 'invitation_list', 'invitation_revoke', 'invitation_accept')
  loop execute format('grant execute on function %s to authenticated', f); end loop;
  -- The function that creates accounts asks this first.
  grant execute on function b360.invitation_find(text, text) to service_role;
end $$;
