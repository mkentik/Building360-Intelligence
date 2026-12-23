\set ON_ERROR_STOP on
\set QUIET on
-- Migration 14: bookings on the server, and debt reminders that reach only the person who owes. People of 91_connect.sql: 1 admin, 2 manager, 3 owner U1, 4 owner U2, 5 tenant U1, 6 auditor, 7 contractor, 9 another company.
select id as c from b360.orgs where name = 'Org C (synthetic)' \gset
select set_config('t.c', :'c', false) \gset
create function t.put(o uuid, m jsonb, top jsonb default '{}') returns int language plpgsql as $$
declare v int; s jsonb; begin
  select version, snapshot into v, s from b360.book_versions where org_id = o and building_id = 'bc' order by version desc limit 1;
  insert into b360.book_versions(org_id, building_id, version, snapshot, sha256, committed_by) values (o, 'bc', v + 1, s || top || jsonb_build_object('timezone', 'Europe/Athens', 'units', '[{"code":"U1"},{"code":"U2"}]'::jsonb, 'ext', coalesce(s -> 'ext', '{}') || m), repeat('a', 64), t.u(2));
  return v + 1; end $$;
create function t.day(n int) returns date language sql as $$ select (now() at time zone 'Europe/Athens')::date + n $$;
create function t.bk(o uuid, u text, n int, f int, z int, fac text default 'F1', k uuid default gen_random_uuid()) returns text language sql as $$
  select format('select b360.booking_add(%L, ''bc'', %L, %L, %L, %s, %s, %L)', o, fac, u, t.day(n), f, z, k) $$;
create function t.run(q text) returns text language plpgsql as $$ declare r text; begin execute q into r; return r; end $$;
grant execute on all functions in schema t to public;

do $$ declare o uuid := current_setting('t.c')::uuid; j jsonb; a uuid; b uuid; k uuid := gen_random_uuid(); n int; begin
  perform t.put(o, jsonb_build_object('config', '{"facilities":[{"id":"F1","name":"Meeting room","active":true,"bookable":true},{"id":"F2","name":"Closed room","active":false,"bookable":true},{"id":"F3","name":"No rule","active":true,"bookable":true}]}'::jsonb,
    'maintenance', jsonb_build_object('bookingRules', '{"F1":{"openHour":9,"closeHour":21,"maxHours":2,"maxPerUnitPerWeek":2},"F2":{"openHour":9,"closeHour":21,"maxHours":2,"maxPerUnitPerWeek":2}}'::jsonb,
      'bookings', jsonb_build_array(jsonb_build_object('id', 'BKG-1', 'facilityId', 'F1', 'unit', 'U2', 'by', 'x', 'status', 'confirmed', 'from', t.day(3) || 'T10:00:00Z', 'to', t.day(3) || 'T11:00:00Z'), '{"id":"BAD","facilityId":"F1","status":"confirmed","from":"nonsense"}'::jsonb))));
  perform t.login(t.u(3));
  a := t.run(t.bk(o, 'U1', 1, 10, 12, 'F1', k))::uuid;
  perform t.eq(t.run(t.bk(o, 'U1', 1, 10, 12, 'F1', k))::uuid, a, 'the same press twice makes one booking');
  perform t.throws(t.bk(o, 'U1', 1, 11, 12), 'SLOT_TAKEN', 'an overlapping hour is refused');
  perform t.throws(t.bk(o, 'U1', 3, 10, 11), 'SLOT_TAKEN', 'also over a booking that is only in the book');
  perform t.throws(t.bk(o, 'U2', 2, 10, 11), 'NOT_YOUR_UNIT', 'nobody books for another unit');
  perform t.throws(t.bk(o, 'U1', 2, 8, 10), 'CLOSED_HOURS', 'before opening');
  perform t.throws(t.bk(o, 'U1', 2, 20, 22), 'CLOSED_HOURS', 'after closing');
  perform t.throws(t.bk(o, 'U1', 2, 10, 13), 'TOO_LONG', 'longer than the limit');
  perform t.throws(t.bk(o, 'U1', 2, 12, 12), 'BAD_INPUT', 'an empty time');
  perform t.throws(t.bk(o, 'U1', -1, 10, 11), 'PAST_BOOKING', 'a past day');
  perform t.throws(t.bk(o, 'U1', 91, 10, 11), 'TOO_FAR', 'more than 90 days ahead');
  perform t.throws(t.bk(o, 'U1', 2, 10, 11, 'F2'), 'NOT_BOOKABLE', 'a switched-off facility');
  perform t.throws(t.bk(o, 'U1', 2, 10, 11, 'F3'), 'NOT_BOOKABLE', 'a facility without rules');
  b := t.run(t.bk(o, 'U1', 6, 12, 13))::uuid;
  perform t.throws(t.bk(o, 'U1', 4, 14, 15), 'LIMIT', 'the weekly limit counts later bookings too');
  perform t.login(t.u(5)); perform t.throws(t.bk(o, 'U1', 5, 14, 15), 'LIMIT', 'the limit belongs to the unit, not to the person');
  perform t.run(t.bk(o, 'U1', 20, 14, 15));

  perform t.login(t.u(4)); j := b360.bookings_view(o, 'bc');
  perform t.ok(jsonb_array_length(j -> 'facilities') = 1 and j #>> '{facilities,0,name}' = 'Meeting room' and (j #>> '{facilities,0,close}')::int = 21, 'a resident sees the facilities that can be booked, with their hours');
  perform t.ok((select x ->> 'unit' is null and x ->> 'mine' = 'false' from jsonb_array_elements(j -> 'bookings') x where x ->> 'id' = a::text), 'another unit appears only as taken');
  perform t.ok((select x ->> 'unit' = 'U2' from jsonb_array_elements(j -> 'bookings') x where x ->> 'id' = 'BKG-1'), 'the own unit is shown');
  perform t.throws(format('select b360.booking_cancel(%L, null)', a), 'FORBIDDEN', 'nobody cancels the booking of another');
  perform t.login(t.u(5)); perform t.throws(format('select b360.booking_cancel(%L, null)', a), 'FORBIDDEN', 'also not of another person in the unit');
  perform t.login(t.u(3)); perform b360.booking_cancel(b, null);
  perform t.throws(format('select b360.booking_cancel(%L, null)', b), 'ALREADY_CANCELLED', 'once');
  perform t.ok(not exists (select 1 from jsonb_array_elements(b360.bookings_view(o, 'bc') -> 'bookings') x where x ->> 'id' = b::text), 'a cancelled booking leaves the list');
  b := t.run(t.bk(o, 'U1', 6, 12, 13))::uuid;
  perform t.ok(b is not null, 'and the slot is free again');

  perform t.login(t.u(2)); j := b360.bookings_view(o, 'bc');
  perform t.ok((select x ->> 'unit' = 'U1' from jsonb_array_elements(j -> 'bookings') x where x ->> 'id' = a::text), 'the management sees the unit');
  perform t.throws(format('select b360.booking_cancel(%L, '' '')', a), 'BAD_INPUT', 'the management gives a reason');
  perform b360.booking_cancel(a, 'Repair of the floor');
  perform t.run(t.bk(o, 'U2', 1, 10, 11));
  perform t.login(t.u(3));
  perform t.ok((select x ->> 'note' = 'Repair of the floor' from jsonb_array_elements(b360.bookings_view(o, 'bc') -> 'cancelled') x where x ->> 'id' = a::text), 'the resident reads why');
  perform t.login(t.u(4)); perform t.eq(jsonb_array_length(b360.bookings_view(o, 'bc') -> 'cancelled'), 0, 'others do not');
  perform t.login(t.u(1)); perform t.throws(t.bk(o, 'U1', 30, 10, 11), 'FORBIDDEN', 'the company administrator reads only');
  perform t.login(t.u(6)); perform t.ok(b360.bookings_view(o, 'bc') is not null, 'an auditor reads'); perform t.throws(t.bk(o, 'U1', 30, 10, 11), 'FORBIDDEN', 'and books nothing');
  perform t.login(t.u(7)); perform t.throws(format('select b360.bookings_view(%L, ''bc'')', o), 'FORBIDDEN', 'a contractor reads none');
  perform t.login(t.u(9)); perform t.throws(format('select b360.bookings_view(%L, ''bc'')', o), 'FORBIDDEN', 'another company reads none'); perform t.throws(format('select b360.booking_cancel(%L, ''x'')', b), 'FORBIDDEN', 'and cancels none');
  perform t.login(t.u(3), 'aal1'); perform t.throws(t.bk(o, 'U1', 30, 10, 11), 'MFA_REQUIRED', 'the second step is required');
  perform t.login(t.u(3)); perform t.throws('select * from b360.bookings', 'permission denied', 'nobody reads the table directly');
  perform t.anon(); perform t.throws(t.bk(o, 'U1', 30, 10, 11), 'permission denied', 'nor a visitor'); perform t.logout();
  perform t.eq((select count(*)::int from b360.notifications where kind = 'booking' and user_id = t.u(3)), 1, 'one notice about the booking that the management cancelled');
  perform t.ok(not exists (select 1 from b360.notifications where kind = 'booking' and (user_id <> t.u(3) or ref::text like '%Repair%')), 'to nobody else and without the reason');
  insert into b360.bookings(org_id, building_id, facility_id, unit, user_id, key, day, from_hour, to_hour, status) select o, 'bc', 'F1', 'U1', t.u(3), gen_random_uuid(), t.day(0), 9, 10, 'cancelled' from generate_series(1, 30);
  perform t.login(t.u(3)); perform t.throws(t.bk(o, 'U1', 40, 10, 11), 'TOO_MANY', 'nobody floods the list'); perform t.logout();
  update b360.bookings set day = day - 400 where id = b; perform b360.bookings_clean();
  perform t.ok(not exists (select 1 from b360.bookings where id = b), 'bookings older than a year are deleted');
end $$;

-- Reminders. U1 has an owner (3) and a tenant (5); U2 has an owner (4).
create function t.ch(id text, u text, amt int, d int, p text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('id', id, 'kind', 'expense', 'unit', u, 'amountMinor', amt, 'dueDate', t.day(d), 'payer', p)) $$;
create function t.rem(variadic x text[]) returns jsonb language sql as $$
  select jsonb_build_object('treasury', jsonb_build_object('optOut', '[]'::jsonb, 'reminders', (select jsonb_agg(jsonb_build_object('id', split_part(e, ':', 1), 'unit', split_part(e, ':', 2), 'at', now(), 'text', 'secret 999')) from unnest(x) e))) $$;
create function t.nr(u uuid) returns int language sql security definer as $$ select count(*)::int from b360.notifications where kind = 'reminder' and user_id = u $$;
grant execute on all functions in schema t to public;
do $$ declare o uuid := current_setting('t.c')::uuid; j jsonb; begin
  update b360.memberships set valid_from = current_date - 20 where user_id = t.u(5) and unit = 'U1';
  -- U1: the owner owes 100 of 150, the tenant 70, one charge from before the tenant came (40), one not due yet, one cancelled.
  perform t.put(o, t.rem('R1:U1', 'R2:U2'), jsonb_build_object('charges', jsonb_build_array(t.ch('C1', 'U1', 15000, -30), t.ch('C2', 'U1', 7000, -10, 'tenant'), t.ch('C3', 'U1', 4000, -60, 'tenant'), t.ch('C4', 'U1', 9900, 5), t.ch('C5', 'U1', 8800, -30)),
    'payments', '[{"id":"P1","unit":"U1","allocations":[{"chargeId":"C1","amountMinor":5000}]},{"id":"P2","unit":"U1","allocations":[{"chargeId":"C2","amountMinor":7000}]}]'::jsonb, 'reversals', '[{"id":"V1","kind":"payment","targetId":"P2"},{"id":"V2","kind":"charge","targetId":"C5"}]'::jsonb));
  perform t.eq(t.nr(t.u(3)), 1, 'the owner gets a notice'); perform t.eq(t.nr(t.u(5)), 1, 'the tenant with an own debt too'); perform t.eq(t.nr(t.u(4)), 0, 'a unit without debt gets none');
  perform t.ok(not exists (select 1 from b360.notifications where kind = 'reminder' and (ref::text ~ '999|15000|10000|14000|7000')), 'the notice has no amount');
  perform t.login(t.u(3)); j := b360.reminders_mine(o, 'bc');
  perform t.ok(jsonb_array_length(j) = 1 and (j #>> '{0,overdueMinor}')::int = 14000 and j #>> '{0,unit}' = 'U1' and j #>> '{0,since}' = t.day(-60)::text, 'the owner sees the own debt and the old one, not that of the tenant');
  perform t.ok(j::text !~ 'secret|7000|21000', 'and no text from the book');
  perform t.login(t.u(5)); perform t.eq((b360.reminders_mine(o, 'bc') #>> '{0,overdueMinor}')::int, 7000, 'the tenant sees only the own debt since the start of the tenancy');
  perform t.login(t.u(4)); perform t.eq(jsonb_array_length(b360.reminders_mine(o, 'bc')), 0, 'another unit sees nothing'); perform t.throws(format('select b360.reminders_sent(%L, ''bc'')', o), 'FORBIDDEN', 'nor who was reminded');
  perform t.login(t.u(7)); perform t.throws(format('select b360.reminders_mine(%L, ''bc'')', o), 'FORBIDDEN', 'a contractor reads none');
  perform t.login(t.u(9)); perform t.throws(format('select b360.reminders_mine(%L, ''bc'')', o), 'FORBIDDEN', 'another company reads none');
  perform t.login(t.u(5), 'aal1'); perform t.throws(format('select b360.reminders_mine(%L, ''bc'')', o), 'MFA_REQUIRED', 'the second step is required');
  perform t.login(t.u(2)); j := b360.reminders_sent(o, 'bc');
  perform t.ok((select (x ->> 'people')::int = 2 from jsonb_array_elements(j) x where x ->> 'unit' = 'U1') and (select (x ->> 'people')::int = 0 from jsonb_array_elements(j) x where x ->> 'unit' = 'U2'), 'the management sees how many people were told'); perform t.logout();
  perform t.put(o, t.rem('R1:U1', 'R2:U2')); perform t.eq(t.nr(t.u(3)), 1, 'the next save gives no second notice');
  perform t.put(o, t.rem('R1:U1', 'R2:U2', 'R3:U1')); perform t.eq(t.nr(t.u(3)), 1, 'a second reminder in the same week gives no notice');
  update b360.reminder_log set at = at - interval '8 days';
  perform t.put(o, jsonb_set(t.rem('R1:U1', 'R2:U2', 'R3:U1', 'R4:U1'), '{treasury,optOut}', '["U1"]')); perform t.eq(t.nr(t.u(3)), 1, 'nor for a unit without reminders');
  perform t.put(o, t.rem('R1:U1', 'R2:U2', 'R3:U1', 'R4:U1', 'R5:U1')); perform t.eq(t.nr(t.u(3)), 2, 'a week later there is one');
  perform t.put(o, t.rem('R1:U1', 'R5:U1'), '{"payments":[{"id":"P1","unit":"U1","allocations":[{"chargeId":"C1","amountMinor":15000},{"chargeId":"C3","amountMinor":4000}]}],"reversals":[{"id":"V2","kind":"charge","targetId":"C5"}]}');
  perform t.login(t.u(3)); perform t.eq(jsonb_array_length(b360.reminders_mine(o, 'bc')), 0, 'after the payment the reminder is gone'); perform t.logout();
  perform t.put(o, '{"treasury":{"reminders":"text"}}', '{"charges":[{"unit":"U1","amountMinor":"x","dueDate":"y"}]}');
  perform t.login(t.u(3)); perform t.eq(jsonb_array_length(b360.reminders_mine(o, 'bc')), 0, 'broken data breaks neither the save nor the page'); perform t.logout();
end $$;
