\set ON_ERROR_STOP on
\set QUIET on
-- Migration 13: access given again, and announcements for residents. People of 91_connect.sql: 1 admin, 2 manager, 3 owner U1, 4 owner U2, 5 tenant U1, 6 auditor, 7 contractor, 8 treasurer, 9 another company.
select id as c from b360.orgs where name = 'Org C (synthetic)' \gset
select set_config('t.c', :'c', false) \gset

do $$ declare o uuid := current_setting('t.c')::uuid; nu uuid := '94000000-0000-0000-0000-000000000001'; a uuid; b uuid; i jsonb; n int; begin
  insert into auth.users(id, email) values (nu, 'again@example.invalid');
  perform t.login(t.u(1));
  a := b360.grant_membership(o, 'bc', nu, 'auditor');
  perform t.throws(format('select b360.grant_membership(%L, ''bc'', %L, ''auditor'')', o, nu), 'ALREADY_GRANTED', 'the same active access is not given twice');
  perform b360.revoke_membership(o, a);
  b := b360.grant_membership(o, 'bc', nu, 'auditor');
  perform t.ok(a <> b, 'access that ended today can be given again today');
  perform b360.revoke_membership(o, b); b := b360.grant_membership(o, 'bc', nu, 'auditor');
  perform t.logout();
  perform t.eq((select count(*)::int from b360.memberships where user_id = nu and revoked_at is not null), 2, 'each ended access stays in the history');
  perform t.eq((select count(*)::int from b360.memberships where user_id = nu and revoked_at is null), 1, 'one access is active');
  perform t.login(nu); perform t.eq(jsonb_array_length(b360.my_access() -> 'memberships'), 1, 'the person has the access');
  perform t.login(t.u(1)); perform b360.revoke_membership(o, b); 
  perform t.login(nu); perform t.eq(jsonb_array_length(b360.my_access() -> 'memberships'), 0, 'and loses it at once when it ends');
  -- the same through invitations
  perform t.login(t.u(1)); i := b360.invitation_create(o, 'bc', 'contractor', null, 'again@example.invalid');
  perform t.login(nu); perform b360.invitation_accept(i ->> 'code');
  perform t.logout(); select id into a from b360.memberships where user_id = nu and role = 'contractor' and revoked_at is null;
  perform t.login(t.u(1)); perform b360.revoke_membership(o, a); i := b360.invitation_create(o, 'bc', 'contractor', null, 'again@example.invalid');
  perform t.login(nu); perform b360.invitation_accept(i ->> 'code'); perform t.logout();
  perform t.ok((select revoked_at is not null from b360.memberships where id = a), 'a new invitation does not erase the end of the old access');
  perform t.eq((select count(*)::int from b360.memberships where user_id = nu and role = 'contractor' and revoked_at is null), 1, 'the invitation gives a new access');
  update b360.memberships set revoked_at = now() where user_id = nu and revoked_at is null;
end $$;

-- Announcements. d(n) is a date in the time zone of the building.
create function t.ann(id text, extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('id', id, 'title', 'Title ' || id, 'body', 'Body ' || id, 'at', '2027-01-01T10:00:00Z', 'by', 'secret-author', 'audience', 'all', 'requireConfirm', true, 'confirmedBy', '["someone"]'::jsonb, 'pinned', false) || extra $$;
create function t.d(n int) returns text language sql as $$ select ((now() at time zone 'Europe/Athens')::date + n)::text $$;
create function t.put_ann(o uuid, a jsonb, tz text default 'Europe/Athens') returns int language plpgsql as $$
declare v int; s jsonb; begin
  select version, snapshot into v, s from b360.book_versions where org_id = o and building_id = 'bc' order by version desc limit 1;
  insert into b360.book_versions(org_id, building_id, version, snapshot, sha256, committed_by) values (o, 'bc', v + 1, s || jsonb_build_object('timezone', tz, 'ext', coalesce(s -> 'ext', '{}') || jsonb_build_object('community', jsonb_build_object('announcements', a))), repeat('a', 64), t.u(2));
  return v + 1; end $$;
create function t.ids(o uuid) returns text language sql as $$ select coalesce(string_agg(x ->> 'id', ',' order by x ->> 'id'), '') from jsonb_array_elements(b360.announcements_mine(o, 'bc')) x $$;
grant execute on all functions in schema t to public;

do $$ declare o uuid := current_setting('t.c')::uuid; j jsonb; n int; begin
  perform t.put_ann(o, jsonb_build_array(t.ann('A1'), t.ann('A2', '{"audience":"owners"}'), t.ann('A3', '{"audience":"tenants"}'), t.ann('A4', '{"draft":true}'),
    t.ann('A5', jsonb_build_object('publishOn', t.d(1))), t.ann('A6', jsonb_build_object('publishOn', t.d(0))), t.ann('A7', jsonb_build_object('expires', t.d(0))), t.ann('A8', jsonb_build_object('expires', t.d(1), 'requireConfirm', false))));
  perform t.login(t.u(3)); perform t.eq(t.ids(o), 'A1,A2,A6,A8', 'an owner reads what is published, for owners or for all, and not expired');
  j := b360.announcements_mine(o, 'bc');
  perform t.ok(j::text not like '%secret-author%' and j::text not like '%someone%', 'no author and no names of others');
  perform t.login(t.u(5)); perform t.eq(t.ids(o), 'A1,A3,A6,A8', 'a tenant reads those for tenants');
  perform t.login(t.u(5), 'aal1'); perform t.throws(format('select b360.announcements_mine(%L, ''bc'')', o), 'MFA_REQUIRED', 'the second step is required');
  perform t.login(t.u(7)); perform t.throws(format('select b360.announcements_mine(%L, ''bc'')', o), 'FORBIDDEN', 'a contractor reads none');
  perform t.login(t.u(9)); perform t.throws(format('select b360.announcements_mine(%L, ''bc'')', o), 'FORBIDDEN', 'another company reads none');
  perform t.anon(); perform t.throws(format('select b360.announcements_mine(%L, ''bc'')', o), 'permission denied', 'nor a visitor'); perform t.logout();

  perform t.login(t.u(3)); perform b360.announcement_confirm(o, 'bc', 'A1'); perform b360.announcement_confirm(o, 'bc', 'A1');
  perform t.ok((select (x ->> 'confirmed')::boolean from jsonb_array_elements(b360.announcements_mine(o, 'bc')) x where x ->> 'id' = 'A1'), 'the owner sees the own confirmation');
  perform t.throws(format('select b360.announcement_confirm(%L, ''bc'', ''A3'')', o), 'NOT_FOUND', 'no confirmation for an announcement of others');
  perform t.throws(format('select b360.announcement_confirm(%L, ''bc'', ''A4'')', o), 'NOT_FOUND', 'nor for a draft');
  perform t.throws(format('select b360.announcement_confirm(%L, ''bc'', ''A8'')', o), 'BAD_INPUT', 'nor where none is asked');
  perform t.throws(format('select b360.announcements_confirmed(%L, ''bc'')', o), 'FORBIDDEN', 'a resident cannot read who confirmed');
  perform t.login(t.u(5)); perform t.ok(not (select (x ->> 'confirmed')::boolean from jsonb_array_elements(b360.announcements_mine(o, 'bc')) x where x ->> 'id' = 'A1'), 'another resident does not');
  perform t.login(t.u(2)); j := b360.announcements_confirmed(o, 'bc');
  perform t.eq((j #>> '{A1,count}')::int, 1, 'management sees one confirmation, counted once');
  perform t.ok((j #>> '{A1,of}')::int > (j #>> '{A3,of}')::int and (j #>> '{A3,of}')::int >= 1, 'and how many people it is for');
  perform t.throws('select * from b360.announcement_confirmations', 'permission denied', 'nobody reads the table directly');
  perform t.logout();
  perform t.eq((select count(*)::int from b360.notifications where user_id = t.u(3) and kind = 'announcement'), (select case when extract(hour from now() at time zone 'Europe/Athens') >= 8 then 4 else 3 end), 'a notice for each visible announcement; a dated one waits for 8 in the morning');
  perform t.ok(not exists (select 1 from b360.notifications where kind = 'announcement' and (user_id in (t.u(7), t.u(9)) or ref::text like '%Title%')), 'no notice to others, and no text in it');
  select count(*) into n from b360.notifications where kind = 'announcement' and ref ->> 'announcement' <> 'A6';
  perform t.put_ann(o, jsonb_build_array(t.ann('A1'), t.ann('A2', '{"audience":"owners"}')));
  perform t.eq((select count(*)::int from b360.notifications where kind = 'announcement' and ref ->> 'announcement' <> 'A6'), n, 'the next save gives no second notice');
  -- The day of a scheduled announcement arrives without any save.
  perform t.put_ann(o, jsonb_build_array(t.ann('B1', jsonb_build_object('publishOn', t.d(1)))));
  perform b360.announcements_due(((t.d(1))::timestamp + interval '7 hours') at time zone 'Europe/Athens');
  perform t.ok(not exists (select 1 from b360.notifications where ref ->> 'announcement' = 'B1'), 'no notice in the night');
  perform b360.announcements_due(((t.d(1))::timestamp + interval '9 hours') at time zone 'Europe/Athens');
  perform b360.announcements_due(((t.d(1))::timestamp + interval '10 hours') at time zone 'Europe/Athens');
  perform t.eq((select count(*)::int from b360.notifications where ref ->> 'announcement' = 'B1' and user_id = t.u(3)), 1, 'one notice in the morning of its date');
  -- Hostile or broken content in the book must not break saving or reading.
  perform t.put_ann(o, '"text"'); perform t.login(t.u(3)); perform t.eq(t.ids(o), '', 'broken data gives an empty list'); perform t.logout();
  perform t.put_ann(o, jsonb_build_array(t.ann('C1')), 'No/Where'); perform t.login(t.u(3)); perform t.eq(t.ids(o), 'C1', 'an unknown time zone does not stop reading');
  perform t.throws('select b360.announcements_due()', 'permission denied', 'a user cannot start the job'); perform t.logout();
end $$;
