\set ON_ERROR_STOP on
\set QUIET on
-- Migration 12: payment declarations and invitations. People of 91_connect.sql: 1 admin, 2 manager, 3 owner U1, 4 owner U2, 5 tenant U1, 6 auditor, 7 contractor, 8 treasurer, 9 another company.
select id as c from b360.orgs where name = 'Org C (synthetic)' \gset
select id as d from b360.orgs where name = 'Org D (synthetic)' \gset
select set_config('t.c', :'c', false), set_config('t.d', :'d', false) \gset
do $$ declare o uuid := current_setting('t.c')::uuid; d jsonb; e jsonb; k uuid := gen_random_uuid(); q text; n int; v int; begin
  perform t.login(t.u(3));
  d := b360.declaration_add(o, 'bc', 'U1', 5000, current_date, 'bank', 'TRX 77', k);
  perform t.eq(b360.declaration_add(o, 'bc', 'U1', 5000, current_date, 'bank', 'TRX 77', k) ->> 'id', d ->> 'id', 'the same declaration is stored once');
  perform t.throws(format('select b360.declaration_add(%L, ''bc'', ''U2'', 1, current_date, ''bank'', null, gen_random_uuid())', o), 'FORBIDDEN', 'a resident declares only for the own unit');
  perform t.throws(format('select b360.declaration_add(%L, ''bc'', ''U1'', 0, current_date, ''bank'', null, gen_random_uuid())', o), 'BAD_INPUT', 'an amount of zero is refused');
  perform t.throws(format('select b360.declaration_add(%L, ''bc'', ''U1'', 1, current_date, ''bank'', ''GR16 0110 1250 0000 0001 2300 695'', gen_random_uuid())', o), 'SENSITIVE_REFERENCE', 'an account number is refused');
  perform t.throws(format('select b360.declaration_list(%L, ''bc'')', o), 'FORBIDDEN', 'a resident cannot list declarations of the building');
  perform t.throws(format('select b360.declaration_decide(%L, true, ''P1'', null)', d ->> 'id'), 'FORBIDDEN', 'a resident cannot confirm');
  perform t.login(t.u(5)); perform t.eq(jsonb_array_length(b360.declaration_mine(o, 'bc')), 0, 'the tenant does not see the declaration of the owner of the same unit');
  perform t.login(t.u(3), 'aal1'); perform t.throws(format('select b360.declaration_mine(%L, ''bc'')', o), 'MFA_REQUIRED', 'declarations need the second step');
  perform t.login(t.u(9)); perform t.throws(format('select b360.declaration_list(%L, ''bc'')', o), 'FORBIDDEN', 'another company cannot list declarations');
  perform t.throws(format('select b360.declaration_decide(%L, false, null, ''x'')', d ->> 'id'), 'FORBIDDEN', 'another company cannot decide');
  perform t.logout();
  perform t.eq((select count(*)::int from b360.notifications where ref ->> 'declaration' = d ->> 'id'), 3, 'administrator, manager and treasurer are asked');
  perform t.ok(not exists (select 1 from b360.notifications where ref ? 'declaration' and ref::text like '%5000%'), 'the notice has no amount');
  select max(version) into v from b360.book_versions where org_id = o and building_id = 'bc';
  insert into b360.book_versions(org_id, building_id, version, snapshot, sha256, committed_by) values (o, 'bc', v + 1, jsonb_build_object('units', '[{"code":"U1"},{"code":"U2"}]'::jsonb, 'payments', '[{"id":"P1","unit":"U1","amountMinor":5000},{"id":"P2","unit":"U1","amountMinor":4000},{"id":"P3","unit":"U2","amountMinor":5000},{"id":"P4","unit":"U1","amountMinor":5000}]'::jsonb, 'reversals', '[{"kind":"payment","targetId":"P4"}]'::jsonb), repeat('3', 64), t.u(2));
  perform t.login(t.u(6)); perform t.eq(jsonb_array_length(b360.declaration_list(o, 'bc')), 1, 'an auditor can read');
  perform t.throws(format('select b360.declaration_decide(%L, true, ''P1'', null)', d ->> 'id'), 'FORBIDDEN', 'but not decide');
  perform t.login(t.u(2));
  foreach q in array array['P2', 'P3', 'P4', 'P9'] loop perform t.throws(format('select b360.declaration_decide(%L, true, %L, null)', d ->> 'id', q), 'PAYMENT_MISMATCH', 'no confirmation with another amount, another unit, a reversed or an unknown payment (' || q || ')'); end loop;
  perform t.throws(format('select b360.declaration_decide(%L, false, null, '' '')', d ->> 'id'), 'BAD_INPUT', 'a refusal needs a reason');
  perform b360.declaration_decide((d ->> 'id')::uuid, true, 'P1', null);
  perform t.throws(format('select b360.declaration_decide(%L, false, null, ''x'')', d ->> 'id'), 'ALREADY_DECIDED', 'a declaration is decided once');
  perform t.login(t.u(3)); e := b360.declaration_add(o, 'bc', 'U1', 5000, current_date, 'bank', null, gen_random_uuid());
  perform t.eq((select x ->> 'status' from jsonb_array_elements(b360.declaration_mine(o, 'bc')) x where x ->> 'id' = d ->> 'id'), 'confirmed', 'the resident sees the confirmation');
  perform t.login(t.u(8)); perform t.throws(format('select b360.declaration_decide(%L, true, ''P1'', null)', e ->> 'id'), 'PAYMENT_USED', 'one payment confirms one declaration');
  perform b360.declaration_decide((e ->> 'id')::uuid, false, null, 'Not in the bank statement');
  perform t.logout(); perform t.ok(exists (select 1 from b360.notifications where user_id = t.u(3) and kind = 'payment' and ref ->> 'declaration' = e ->> 'id'), 'the resident gets a notice about a refusal');
  perform t.login(t.u(3)); e := b360.declaration_add(o, 'bc', 'U1', 1, current_date, 'cash', null, gen_random_uuid());
  perform t.login(t.u(5)); perform t.throws(format('select b360.declaration_withdraw(%L)', e ->> 'id'), 'NOT_FOUND', 'nobody withdraws the declaration of another person');
  perform t.login(t.u(3)); perform b360.declaration_withdraw((e ->> 'id')::uuid);
  perform t.eq(jsonb_array_length(b360.declaration_mine(o, 'bc')), 3, 'the history stays');
  perform b360.declaration_add(o, 'bc', 'U1', i, current_date, 'cash', null, gen_random_uuid()) from generate_series(1, 10) i;
  perform t.throws(format('select b360.declaration_add(%L, ''bc'', ''U1'', 1, current_date, ''cash'', null, gen_random_uuid())', o), 'RATE_LIMIT', 'at most ten open declarations');
  perform t.logout();
  select max(version) into n from b360.book_versions where org_id = o and building_id = 'bc';
  perform t.eq(n, v + 1, 'declarations and decisions never change the ledger');
end $$;

insert into auth.users(id, email) values ('93000000-0000-0000-0000-000000000001', 'New.Resident@example.invalid'), ('93000000-0000-0000-0000-000000000002', 'someone.else@example.invalid');
do $$ declare o uuid := current_setting('t.c')::uuid; nu uuid := '93000000-0000-0000-0000-000000000001'; el uuid := '93000000-0000-0000-0000-000000000002'; i jsonb; j jsonb; begin
  perform t.login(t.u(2));
  i := b360.invitation_create(o, 'bc', 'owner', 'U2', ' new.resident@EXAMPLE.invalid ');
  perform t.ok(i ->> 'code' ~ '^([A-HJ-NP-Z2-9]{5}-){3}[A-HJ-NP-Z2-9]{5}$', 'the code has 20 characters without similar letters');
  perform t.throws(format('select b360.invitation_create(%L, ''bc'', ''manager'', null, ''a@example.invalid'')', o), 'FORBIDDEN', 'a manager cannot invite a manager');
  perform t.throws(format('select b360.invitation_create(%L, ''bc'', ''org_admin'', null, ''a@example.invalid'')', o), 'FORBIDDEN', 'nor a company administrator');
  perform t.throws(format('select b360.invitation_create(%L, ''bc'', ''owner'', ''U77'', ''a@example.invalid'')', o), 'NOT_FOUND', 'an unknown unit is refused');
  perform t.throws(format('select b360.invitation_create(%L, ''bc'', ''owner'', null, ''a@example.invalid'')', o), 'BAD_INPUT', 'a resident needs a unit');
  perform t.login(t.u(1)); perform t.throws(format('select b360.invitation_create(%L, ''bc'', ''org_admin'', null, ''a@example.invalid'')', o), 'BAD_INPUT', 'nobody invites an administrator with a code');
  perform t.login(t.u(8)); perform t.throws(format('select b360.invitation_create(%L, ''bc'', ''owner'', ''U1'', ''a@example.invalid'')', o), 'FORBIDDEN', 'a treasurer cannot invite');
  perform t.login(t.u(3)); perform t.throws(format('select b360.invitation_list(%L, ''bc'')', o), 'FORBIDDEN', 'a resident cannot see invitations');
  perform t.login(t.u(9)); perform t.throws(format('select b360.invitation_create(%L, ''bc'', ''owner'', ''U1'', ''a@example.invalid'')', o), 'FORBIDDEN', 'another company cannot invite');
  perform t.throws(format('select b360.invitation_revoke(%L)', i ->> 'id'), 'FORBIDDEN', 'nor withdraw an invitation');
  perform t.throws(format('select b360.invitation_find(%L, ''new.resident@example.invalid'')', i ->> 'code'), 'permission denied', 'a user cannot test codes');
  perform t.logout();
  perform t.ok(not exists (select 1 from b360.invitations x where x::text like '%' || (i ->> 'code') || '%') and not exists (select 1 from b360.server_audit where detail::text like '%' || (i ->> 'code') || '%'), 'the code itself is stored nowhere');
  perform t.worker(); perform t.eq(b360.invitation_find(lower(i ->> 'code'), 'NEW.resident@example.invalid')::text, i ->> 'id', 'the account function can check a code');
  perform t.ok(b360.invitation_find(i ->> 'code', 'someone.else@example.invalid') is null, 'not with another email');
  perform t.login(el); perform t.throws(format('select b360.invitation_accept(%L)', i ->> 'code'), 'INVITE_INVALID', 'another account cannot use the code');
  perform t.login(nu, 'aal1'); perform t.throws(format('select b360.invitation_accept(%L)', i ->> 'code'), 'MFA_REQUIRED', 'no access before the second step');
  perform t.login(nu); perform t.throws('select b360.invitation_accept(''AAAAA-AAAAA-AAAAA-AAAAA'')', 'INVITE_INVALID', 'a wrong code gives the same answer');
  -- a new code replaces the old one
  perform t.login(t.u(2)); j := b360.invitation_create(o, 'bc', 'owner', 'U2', 'new.resident@example.invalid');
  perform t.login(nu); perform t.throws(format('select b360.invitation_accept(%L)', i ->> 'code'), 'INVITE_INVALID', 'the replaced code is dead');
  perform t.eq(b360.invitation_accept(j ->> 'code') ->> 'unit', 'U2', 'the invited person gets the unit');
  perform t.logout(); perform t.eq((select string_agg(role || ':' || unit, ',') from b360.memberships where user_id = nu), 'owner:U2', 'and only this unit'); perform t.login(nu);
  perform t.throws(format('select b360.invitation_accept(%L)', j ->> 'code'), 'INVITE_INVALID', 'a code works once');
  -- expired, withdrawn, inviter without rights
  perform t.login(t.u(2)); i := b360.invitation_create(o, 'bc', 'tenant', 'U1', 'someone.else@example.invalid');
  perform t.logout(); update b360.invitations set expires_at = now() - interval '1 second' where id = (i ->> 'id')::uuid;
  perform t.login(el); perform t.throws(format('select b360.invitation_accept(%L)', i ->> 'code'), 'INVITE_INVALID', 'an expired code is refused');
  perform t.login(t.u(2)); i := b360.invitation_create(o, 'bc', 'tenant', 'U1', 'someone.else@example.invalid'); perform b360.invitation_revoke((i ->> 'id')::uuid);
  perform t.login(el); perform t.throws(format('select b360.invitation_accept(%L)', i ->> 'code'), 'INVITE_INVALID', 'a withdrawn code is refused');
  perform t.login(t.u(2)); i := b360.invitation_create(o, 'bc', 'tenant', 'U1', 'someone.else@example.invalid');
  perform t.logout(); update b360.memberships set revoked_at = now() where user_id = t.u(2) and org_id = o;
  perform t.login(el); perform t.throws(format('select b360.invitation_accept(%L)', i ->> 'code'), 'INVITE_INVALID', 'a code of a manager who lost the role is refused');
  perform t.logout(); update b360.memberships set revoked_at = null where user_id = t.u(2) and org_id = o;
  perform t.login(el); perform b360.invitation_accept(i ->> 'code'); perform t.logout();
  perform t.eq((select count(*)::int from b360.memberships where user_id in (nu, el)), 2, 'two accepted invitations, two memberships');
end $$;
