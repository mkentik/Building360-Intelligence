\set ON_ERROR_STOP on
\set QUIET on
-- Building360 Connect (migration 10): channels, privacy, tenant isolation, receipts, limits, notifications, push outbox.
insert into auth.users(id, email) select ('91000000-0000-0000-0000-00000000000' || n)::uuid, 'c' || n || '@example.invalid' from generate_series(1, 9) n;
select b360.bootstrap_org('Org C (synthetic)', '91000000-0000-0000-0000-000000000001') as c \gset
select b360.bootstrap_org('Org D (synthetic)', '91000000-0000-0000-0000-000000000009') as d \gset
insert into b360.buildings(org_id, id, name, address) select x, 'bc', 'C', '{"street":"Test","number":"1","postalCode":"10000","city":"Athens","country":"GR"}'::jsonb from (values (:'c'::uuid), (:'d'::uuid)) v(x);
-- 1 admin, 2 manager, 3 owner U1, 4 owner U2, 5 tenant U1, 6 auditor, 7 contractor, 8 treasurer, 9 another company
insert into b360.memberships(org_id, building_id, user_id, role, unit) values
  (:'c', 'bc', '91000000-0000-0000-0000-000000000002', 'manager', null), (:'c', 'bc', '91000000-0000-0000-0000-000000000003', 'owner', 'U1'), (:'c', 'bc', '91000000-0000-0000-0000-000000000004', 'owner', 'U2'),
  (:'c', 'bc', '91000000-0000-0000-0000-000000000005', 'tenant', 'U1'), (:'c', 'bc', '91000000-0000-0000-0000-000000000006', 'auditor', null), (:'c', 'bc', '91000000-0000-0000-0000-000000000007', 'contractor', null),
  (:'c', 'bc', '91000000-0000-0000-0000-000000000008', 'treasurer', null), (:'d', 'bc', '91000000-0000-0000-0000-000000000009', 'manager', null);
select set_config('t.c', :'c', false), set_config('t.d', :'d', false) \gset
create function t.u(n int) returns uuid language sql immutable as $$ select ('91000000-0000-0000-0000-00000000000' || n)::uuid $$;
create function t.worker() returns void language plpgsql as $$ begin perform set_config('request.jwt.claims', '', true); set local role service_role; end $$;
create function t.hints(u uuid) returns bigint language sql security definer as $$ select count(*) from realtime.messages where topic = 'b360:user:' || u $$;
create function t.ch(o uuid, id uuid) returns jsonb language sql as $$ select x from jsonb_array_elements(b360.connect_list(o, 'bc')) x where x ->> 'id' = id::text $$;

do $$ declare o uuid := current_setting('t.c')::uuid; d uuid := current_setting('t.d')::uuid; dm uuid; g uuid; b uuid; r jsonb; m1 bigint; m2 bigint; rep bigint; k uuid := gen_random_uuid(); a jsonb; n int; h bigint; begin
  -- people
  perform t.login(t.u(3));
  r := b360.connect_people(o, 'bc');
  perform t.ok(not exists (select 1 from jsonb_array_elements(r) x where x ->> 'userId' in (t.u(4)::text, t.u(5)::text)), 'a resident does not see other residents who did not choose to be visible');
  perform t.ok(exists (select 1 from jsonb_array_elements(r) x where x ->> 'userId' = t.u(2)::text), 'a resident finds the manager');
  perform t.throws(format('select b360.connect_open_direct(%L, ''bc'', %L)', o, t.u(4)), 'FORBIDDEN', 'a resident cannot write to a resident who is not visible');
  perform t.throws(format('select b360.connect_open_direct(%L, ''bc'', %L)', o, t.u(9)), 'FORBIDDEN', 'nobody can write to a person of another company');
  -- direct channel
  dm := b360.connect_open_direct(o, 'bc', t.u(2));
  perform t.eq(b360.connect_open_direct(o, 'bc', t.u(2)), dm, 'a second direct channel for the same two persons is not made');
  r := b360.connect_send(dm, k, 'Private words (synthetic) ΚΑΛΗΜΈΡΑ');
  m1 := (r ->> 'id')::bigint;
  r := b360.connect_send(dm, k, 'Private words (synthetic) ΚΑΛΗΜΈΡΑ');
  perform t.ok((r ->> 'repeat')::boolean and (r ->> 'id')::bigint = m1, 'the same message key is stored once');
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), '' '')', dm), 'BAD_INPUT', 'an empty message is refused');
  perform t.throws(format('select b360.connect_send(%L, null, ''x'')', dm), 'BAD_INPUT', 'a message without a key is refused');
  perform t.login(t.u(2));
  perform t.eq((t.ch(o, dm) ->> 'unread')::int, 1, 'the receiver has one unread message');
  perform t.eq(b360.connect_open_direct(o, 'bc', t.u(3)), dm, 'the other person opens the same channel');
  h := t.hints(t.u(3));
  perform t.eq(jsonb_array_length(b360.connect_sync(o, 'bc', 0)), 1, 'sync returns the new message');
  perform t.eq(t.hints(t.u(3)), h + 1, 'the writer gets a hint at once that the message was delivered');
  perform b360.connect_sync(o, 'bc', 0);
  perform t.eq(t.hints(t.u(3)), h + 1, 'a second sync of the same message gives no second hint');
  -- privacy: management, auditors, other members and other companies
  perform t.login(t.u(1));
  perform t.ok(t.ch(o, dm) is null, 'the company administrator does not see a private channel');
  perform t.throws(format('select b360.connect_history(%L)', dm), 'FORBIDDEN', 'the company administrator cannot read a private channel');
  perform t.eq(jsonb_array_length(b360.list_messages(o, 'bc')), 0, 'the old list function does not show channel messages to management');
  perform t.eq(jsonb_array_length(b360.connect_search(o, 'bc', 'private')), 0, 'search does not reveal private channels');
  perform t.login(t.u(9));
  perform t.throws(format('select b360.connect_history(%L)', dm), 'FORBIDDEN', 'another company cannot read the channel');
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), ''x'')', dm), 'FORBIDDEN', 'another company cannot write in the channel');
  perform t.throws(format('select b360.connect_list(%L, ''bc'')', o), 'FORBIDDEN', 'another company cannot list channels');
  perform t.eq(jsonb_array_length(b360.connect_sync(d, 'bc', 0)), 0, 'the same building id in another company is another building');
  perform t.login(t.u(3), 'aal1');
  perform t.throws(format('select b360.connect_history(%L)', dm), 'MFA_REQUIRED', 'channels need the second step');
  -- receipts
  perform t.login(t.u(3));
  perform t.ok(exists (select 1 from jsonb_array_elements(t.ch(o, dm) -> 'members') x where x ->> 'userId' = t.u(2)::text and (x ->> 'delivered')::bigint = m1 and (x ->> 'read')::bigint = 0), 'the sender sees delivered, not read');
  perform t.login(t.u(2));
  perform b360.connect_read(dm, m1);
  perform t.eq((t.ch(o, dm) ->> 'unread')::int, 0, 'reading clears the counter');
  perform t.ok(not exists (select 1 from jsonb_array_elements(b360.connect_notifications()) x where not (x ->> 'read')::boolean and (x #>> '{ref,message}')::bigint = m1), 'reading clears the notification');
  perform b360.connect_read(dm, 999999999);
  perform t.login(t.u(3));
  perform t.ok(exists (select 1 from jsonb_array_elements(t.ch(o, dm) -> 'members') x where x ->> 'userId' = t.u(2)::text and (x ->> 'read')::bigint = m1), 'the sender sees read, and a reader cannot mark future messages');
  -- search without accents and case
  perform t.eq(jsonb_array_length(b360.connect_search(o, 'bc', 'καλημερα')), 1, 'search ignores Greek accents and case');
  -- building channel
  r := b360.connect_list(o, 'bc');
  select (x ->> 'id')::uuid into b from jsonb_array_elements(r) x where x ->> 'kind' = 'building';
  m2 := (b360.connect_send(b, gen_random_uuid(), 'Hello building (synthetic)') ->> 'id')::bigint;
  perform t.login(t.u(4));
  perform t.eq((t.ch(o, b) ->> 'unread')::int, 1, 'every resident has the building channel');
  perform t.ok(t.ch(o, b) -> 'readers' is not null and not (t.ch(o, b)::text like '%' || t.u(3) || '%' and jsonb_array_length(t.ch(o, b) -> 'members') > 0), 'the building channel shows a count of readers, not names');
  perform b360.connect_read(b, m2);
  perform t.ok(not exists (select 1 from jsonb_array_elements(b360.connect_people(o, 'bc')) x where x ->> 'userId' = t.u(3)::text), 'reading the building channel does not reveal the other readers');
  perform t.login(t.u(7));
  perform t.ok(not exists (select 1 from jsonb_array_elements(b360.connect_list(o, 'bc')) x where x ->> 'kind' = 'building'), 'a contractor has no building channel');
  perform t.throws(format('select b360.connect_history(%L)', b), 'FORBIDDEN', 'a contractor cannot read the building channel');
  -- groups
  perform t.throws(format('select b360.connect_create(%L, ''bc'', ''group'', ''x'', array[%L]::uuid[])', o, t.u(2)), 'FORBIDDEN', 'a contractor does not open groups');
  perform t.login(t.u(3));
  perform t.throws(format('select b360.connect_create(%L, ''bc'', ''group'', ''x'', array[%L]::uuid[])', o, t.u(4)), 'FORBIDDEN', 'a resident cannot add an invisible resident to a group');
  perform t.throws(format('select b360.connect_create(%L, ''bc'', ''service'', ''x'', array[%L]::uuid[])', o, t.u(2)), 'FORBIDDEN', 'a resident does not open a service channel');
  perform t.login(t.u(2));
  g := b360.connect_create(o, 'bc', 'service', 'Lift (synthetic)', array[t.u(3), t.u(7)]);
  perform b360.connect_send(g, gen_random_uuid(), 'Before joining');
  perform b360.connect_add(g, t.u(4));
  perform t.login(t.u(4));
  perform t.eq(jsonb_array_length(b360.connect_history(g)), 0, 'a new member does not read older messages');
  perform t.throws(format('select b360.connect_add(%L, %L)', g, t.u(2)), 'FORBIDDEN', 'only the opener adds members');
  perform t.login(t.u(7));
  perform t.eq(jsonb_array_length(b360.connect_history(g)), 1, 'a contractor reads the service channel they belong to');
  perform t.login(t.u(2));
  perform b360.connect_remove(g, t.u(7));
  perform t.login(t.u(7));
  perform t.throws(format('select b360.connect_history(%L)', g), 'FORBIDDEN', 'a removed member loses the channel');
  -- mute, block, report, moderation
  perform t.login(t.u(3));
  perform b360.connect_mute(dm, now() + interval '1 day');
  perform t.ok(t.ch(o, dm) ->> 'mutedUntil' is not null, 'a channel can be muted');
  perform b360.connect_block(o, 'bc', t.u(2), true);
  perform t.login(t.u(2));
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), ''x'')', dm), 'BLOCKED', 'a blocked person cannot send');
  m1 := (b360.connect_send(b, gen_random_uuid(), 'From the blocked person') ->> 'id')::bigint;
  perform t.login(t.u(3));
  perform t.ok(not exists (select 1 from jsonb_array_elements(b360.connect_history(b)) x where x ->> 'author' = t.u(2)::text), 'messages of a blocked person are hidden in shared channels');
  perform b360.connect_block(o, 'bc', t.u(2), false);
  rep := b360.connect_report(m1, 'Rude (synthetic)');
  perform t.ok(b360.connect_report(m1, 'again') is null, 'one report per person and message');
  perform t.throws(format('select b360.connect_reports_list(%L, ''bc'')', o), 'FORBIDDEN', 'a resident does not see reports');
  perform t.login(t.u(2));
  perform t.throws(format('select b360.connect_decide(%s, true, ''x'')', rep), 'SELF_APPROVAL', 'nobody decides about their own message');
  perform t.login(t.u(9));
  perform t.throws(format('select b360.connect_decide(%s, true, ''x'')', rep), 'FORBIDDEN', 'another company does not moderate');
  perform t.login(t.u(8));
  perform t.eq(b360.connect_reports_list(o, 'bc') #>> '{0,body}', 'From the blocked person', 'a moderator sees the reported message');
  perform b360.connect_decide(rep, true, 'ok');
  perform t.throws(format('select b360.connect_decide(%s, false, ''x'')', rep), 'NOT_OPEN', 'a report is decided once');
  perform t.login(t.u(4));
  perform t.ok(exists (select 1 from jsonb_array_elements(b360.connect_history(b)) x where (x ->> 'id')::bigint = m1 and (x ->> 'hidden')::boolean and x ->> 'body' = ''), 'an upheld report hides the text for everyone');
  -- attachments
  perform t.login(t.u(3));
  perform t.throws(format('select b360.connect_attach(%L, ''a.exe'', ''application/x-msdownload'', 10, repeat(''a'', 64))', dm), 'ATTACHMENT_TYPE', 'a program file is refused');
  perform t.throws(format('select b360.connect_attach(%L, ''a.pdf'', ''application/pdf'', 6000000, repeat(''a'', 64))', dm), 'ATTACHMENT_SIZE', 'a file above 5 MB is refused');
  a := b360.connect_attach(dm, 'a.pdf', 'application/pdf', 100, repeat('a', 64));
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), ''x'', array[%L]::uuid[])', dm, a ->> 'id'), 'ATTACHMENT_MISSING', 'a message cannot point to a file that was not uploaded');
  perform t.throws(format('insert into storage.objects(bucket_id, name) values (''b360-connect'', %L)', o || '/' || dm || '/other'), 'row-level security', 'an upload without a ticket is refused');
  insert into storage.objects(bucket_id, name, metadata) values ('b360-connect', a ->> 'path', '{"size": 100, "mimetype": "application/pdf"}');
  perform t.login(t.u(2));
  perform t.eq((select count(*)::int from storage.objects), 0, 'the file is invisible until the message is sent');
  perform t.login(t.u(3));
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), ''x'', array[%L]::uuid[])', dm, a ->> 'id'), 'ATTACHMENT_PENDING', 'an unchecked file cannot be sent');
  perform t.worker(); perform b360.connect_scan_result((a ->> 'id')::uuid, repeat('a', 64), null);
  perform t.login(t.u(3));
  perform b360.connect_send(dm, gen_random_uuid(), 'File', array[(a ->> 'id')::uuid]);
  perform t.login(t.u(2));
  perform t.eq((select count(*)::int from storage.objects), 1, 'the receiver can read the file');
  foreach n in array array[1, 4, 6, 9] loop perform t.login(t.u(n)); perform t.eq((select count(*)::int from storage.objects), 0, 'person ' || n || ' cannot read the file'); end loop;
  perform t.login(t.u(3), 'aal1');
  perform t.eq((select count(*)::int from storage.objects), 0, 'files need the second step');
  -- tables
  perform t.login(t.u(3));
  foreach k in array array[gen_random_uuid()] loop
    perform t.throws('select * from b360.connect_channels', 'permission denied', 'channel table is closed'); perform t.throws('select * from b360.push_devices', 'permission denied', 'device table is closed');
    perform t.throws('select * from b360.connect_config', 'permission denied', 'configuration table is closed'); perform t.throws('select * from b360.notifications', 'permission denied', 'notification table is closed');
  end loop;
  -- realtime: a person listens to their own topic only, and hints carry no text
  perform set_config('realtime.topic', 'b360:user:' || t.u(3), true);
  perform t.ok((select count(*) from realtime.messages) > 0, 'a person can listen to their own topic');
  perform t.ok(not exists (select 1 from realtime.messages where payload::text like '%synthetic%'), 'hints carry no text');
  perform set_config('realtime.topic', 'b360:user:' || t.u(2), true);
  perform t.eq((select count(*)::int from realtime.messages), 0, 'a person cannot listen to the topic of another person');
  perform t.throws('insert into realtime.messages(topic) values (''x'')', 'permission denied', 'a client cannot broadcast');
  perform t.logout();
  -- lost membership
  update b360.memberships set revoked_at = now() where user_id = t.u(3) and org_id = o;
  perform t.login(t.u(3));
  perform t.throws(format('select b360.connect_history(%L)', dm), 'FORBIDDEN', 'a person who left the building loses the channels at once');
  perform t.eq(jsonb_array_length(b360.connect_notifications()), 0, 'and the notifications of the building');
  perform t.logout();
  update b360.memberships set revoked_at = null where user_id = t.u(3) and org_id = o;
end $$;

-- Quiet hours (Athens is UTC+2 in January and UTC+3 in July)
do $$ begin
  perform t.eq(b360.quiet_end('22:00', '07:00', 'Europe/Athens', '2027-01-10T21:00:00Z'), '2027-01-11T05:00:00Z'::timestamptz, 'quiet hours over midnight end the next morning, local time');
  perform t.eq(b360.quiet_end('22:00', '07:00', 'Europe/Athens', '2027-07-10T01:00:00Z'), '2027-07-10T04:00:00Z'::timestamptz, 'after midnight the same morning ends them, with summer time');
  perform t.eq(b360.quiet_end('22:00', '07:00', 'Europe/Athens', '2027-01-10T12:00:00Z'), '2027-01-10T12:00:00Z'::timestamptz, 'outside quiet hours nothing waits');
  perform t.eq(b360.quiet_end('13:00', '15:00', 'Europe/Athens', '2027-01-10T12:00:00Z'), '2027-01-10T13:00:00Z'::timestamptz, 'quiet hours inside one day');
end $$;

-- Push outbox
do $$ declare o uuid := current_setting('t.c')::uuid; dm uuid; r jsonb; s text; dev uuid; oid uuid; ack uuid; p256 text := repeat('B', 87); au text := repeat('A', 22); m bigint; begin
  select worker_secret into s from b360.connect_config;
  perform t.login(t.u(3));
  perform t.throws('select b360.connect_device_add(''webpush'', ''https://evil.example/x'', repeat(''B'', 87), repeat(''A'', 22), null)', 'BAD_INPUT', 'only known push services are accepted');
  perform t.throws('select b360.connect_device_add(''webpush'', ''https://fcm.googleapis.com@evil.example/x'', repeat(''B'', 87), repeat(''A'', 22), null)', 'BAD_INPUT', 'an address that hides another host is refused');
  perform t.throws('select b360.connect_device_add(''webpush'', ''https://other.google.com/x'', repeat(''B'', 87), repeat(''A'', 22), null)', 'BAD_INPUT', 'another address of the same company is refused');
  dev := b360.connect_device_add('webpush', 'https://fcm.googleapis.com/fcm/send/one', p256, au, 'phone');
  dm := b360.connect_open_direct(o, 'bc', t.u(2));
  perform b360.connect_mute(dm, null);
  perform t.throws('select b360.connect_claim(''wrong'')', 'permission denied', 'a signed-in person cannot reach the push queue');
  perform t.worker();
  perform t.throws('select b360.connect_claim(''wrong'')', 'FORBIDDEN', 'the push queue also needs the worker secret');
  perform t.login(t.u(2));
  m := (b360.connect_send(dm, gen_random_uuid(), 'Secret text (synthetic)') ->> 'id')::bigint;
  perform t.worker();
  r := b360.connect_claim(s);
  perform t.eq(jsonb_array_length(r), 1, 'one message makes one push for one device');
  perform t.ok(r #>> '{0,preview}' is null and r::text not like '%Secret text%', 'the push has no text by default');
  perform t.eq(jsonb_array_length(b360.connect_claim(s)), 0, 'a claimed push is not given to a second worker');
  oid := (r #>> '{0,id}')::uuid; ack := (r #>> '{0,ack}')::uuid;
  perform b360.connect_result(s, oid, 503);
  perform t.logout();
  perform t.ok((select state = 'queued' and next_at > now() from b360.push_outbox where id = oid), 'a temporary failure waits and is tried again');
  update b360.push_outbox set next_at = now() where id = oid;
  perform t.worker();
  r := b360.connect_claim(s);
  perform t.eq(r #>> '{0,id}', oid::text, 'the retry uses the same row, so no duplicate notification appears');
  perform b360.connect_result(s, oid, 201);
  perform b360.connect_ack(ack);
  perform t.logout();
  perform t.eq((select state from b360.push_outbox where id = oid), 'delivered', 'the device confirms the delivery');
  -- preview on, mute, kinds off, quiet hours, emergency
  perform t.login(t.u(3));
  perform b360.connect_prefs_set('{"tz": "Europe/Athens", "preview": true, "off": [], "lang": "en"}');
  perform t.throws('select b360.connect_prefs_set(''{"tz": "Europe/Athens", "off": ["emergency"]}'')', 'BAD_INPUT', 'emergency notices cannot be turned off');
  perform t.throws('select b360.connect_prefs_set(''{"tz": "Mars/Base"}'')', 'BAD_INPUT', 'an unknown time zone is refused');
  perform t.login(t.u(2)); perform b360.connect_send(dm, gen_random_uuid(), 'Shown text');
  perform t.worker(); r := b360.connect_claim(s);
  perform t.eq(r #>> '{0,preview}', 'Shown text', 'a person can turn previews on');
  perform t.login(t.u(3)); perform b360.connect_mute(dm, now() + interval '1 hour');
  perform t.login(t.u(2)); perform b360.connect_send(dm, gen_random_uuid(), 'Muted');
  perform t.worker(); perform t.eq(jsonb_array_length(b360.connect_claim(s)), 0, 'a muted channel sends no push');
  perform t.login(t.u(3)); perform b360.connect_mute(dm, null);
  perform b360.connect_prefs_set('{"tz": "Europe/Athens", "off": ["message"], "lang": "en"}');
  perform t.login(t.u(2)); perform b360.connect_send(dm, gen_random_uuid(), 'Off');
  perform t.worker(); perform t.eq(jsonb_array_length(b360.connect_claim(s)), 0, 'a kind that is off sends no push');
  perform t.login(t.u(3));
  perform b360.connect_prefs_set(jsonb_build_object('tz', 'Europe/Athens', 'off', '[]'::jsonb, 'quietFrom', to_char((now() at time zone 'Europe/Athens') - interval '1 hour', 'HH24:MI'), 'quietTo', to_char((now() at time zone 'Europe/Athens') + interval '1 hour', 'HH24:MI')));
  perform t.login(t.u(2)); m := (b360.connect_send(dm, gen_random_uuid(), 'Quiet') ->> 'id')::bigint;
  perform t.worker(); perform t.eq(jsonb_array_length(b360.connect_claim(s)), 0, 'in quiet hours the push waits');
  perform t.logout();
  perform t.eq((select state from b360.push_outbox q join b360.notifications n on n.id = q.notification_id where (n.ref ->> 'message')::bigint = m), 'queued', 'and stays in the queue for later');
  perform t.login(t.u(3));
  perform t.throws(format('select b360.post_message(%L, ''bc'', ''U1'', ''x'', null, ''emergency'')', o), 'FORBIDDEN', 'a resident cannot send an emergency notice');
  perform t.login(t.u(2)); perform b360.post_message(o, 'bc', null, 'Gas leak (synthetic)', null, 'emergency');
  perform t.worker(); r := b360.connect_claim(s);
  perform t.eq(r #>> '{0,kind}', 'emergency', 'an emergency notice passes quiet hours');
  -- read before sending, expired subscription, device that changes hands
  perform t.login(t.u(3)); perform b360.connect_read(dm, m);
  perform t.logout(); update b360.push_outbox set next_at = now() where state = 'queued';
  perform t.worker(); perform t.eq(jsonb_array_length(b360.connect_claim(s)), 0, 'something already read is not pushed');
  perform b360.connect_result(s, (r #>> '{0,id}')::uuid, 410);
  perform t.logout();
  perform t.ok((select revoked_at is not null from b360.push_devices where id = dev), 'a device that the push service no longer knows is removed');
  perform t.login(t.u(3)); perform b360.connect_device_add('webpush', 'https://fcm.googleapis.com/fcm/send/one', p256, au, 'phone');
  perform b360.connect_prefs_set('{"tz": "Europe/Athens", "off": []}');
  perform t.login(t.u(2)); perform b360.connect_send(dm, gen_random_uuid(), 'For person 3');
  perform t.login(t.u(4)); perform b360.connect_device_add('webpush', 'https://fcm.googleapis.com/fcm/send/one', p256, au, 'phone');
  perform t.worker(); perform t.eq(jsonb_array_length(b360.connect_claim(s)), 0, 'a phone that changed hands does not get the pushes of the previous person');
  perform t.logout();
end $$;

-- Limits
do $$ declare o uuid := current_setting('t.c')::uuid; b uuid; begin
  perform t.login(t.u(5));
  select (x ->> 'id')::uuid into b from jsonb_array_elements(b360.connect_list(o, 'bc')) x where x ->> 'kind' = 'building';
  perform b360.connect_send(b, gen_random_uuid(), 'n' || i) from generate_series(1, 20) i;
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), ''x'')', b), 'RATE_LIMIT', 'the 21st message in a minute is refused');
  perform t.logout();
  insert into b360.connect_limits values (o, 1, 1, 150);
  perform t.login(t.u(8));
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), ''x'')', b), 'QUOTA_MESSAGES', 'the daily limit of the company is enforced');
  perform t.throws(format('select b360.connect_attach(%L, ''a.pdf'', ''application/pdf'', 100, repeat(''a'', 64))', b), 'QUOTA_STORAGE', 'the storage limit of the company is enforced');
  perform b360.post_message(o, 'bc', null, 'Emergency still works', null, 'emergency');
  perform t.ok((b360.connect_stats(o, 'bc') ->> 'storageBytes')::int = 100, 'management sees the use of space');
  perform t.login(t.u(3));
  perform t.throws(format('select b360.connect_stats(%L, ''bc'')', o), 'FORBIDDEN', 'residents do not see the statistics');
  perform t.logout();
  delete from b360.connect_limits;
end $$;

-- Events of the building book
do $$ declare o uuid := current_setting('t.c')::uuid; s jsonb; p jsonb; begin
  p := jsonb_build_object('payments', '[]'::jsonb, 'expenses', '[]'::jsonb, 'approvalPolicy', '{"thresholdMinor": 1000}'::jsonb);
  s := jsonb_build_object('approvalPolicy', '{"thresholdMinor": 1000}'::jsonb, 'payments', '[{"id":"P1","unit":"U1","amountMinor":5000}]'::jsonb, 'expenses', '[{"id":"E1","status":"draft","amountMinor":5000,"period":"2027-01"},{"id":"E2","status":"draft","amountMinor":10,"period":"2027-01"}]'::jsonb,
    'ext', '{"governance":{"assemblies":[{"id":"A1","status":"convened","date":"2027-02-01"},{"id":"A2","status":"open","date":"2027-02-01"}]},"community":{"polls":[{"id":"Q1"}],"incidents":[{"id":"I1","status":"open","title":"Leak"}]},"maintenance":{"workOrders":[{"id":"W1","status":"assigned"}]}}'::jsonb);
  insert into b360.book_versions(org_id, building_id, version, snapshot, sha256, committed_by) values (o, 'bc', 1, p, repeat('0', 64), t.u(2)), (o, 'bc', 2, s, repeat('1', 64), t.u(2));
  perform t.eq((select count(*)::int from b360.notifications where kind = 'payment' and user_id in (t.u(3), t.u(5)) and org_id = o), 2, 'a payment tells the residents of that unit');
  perform t.eq((select count(*)::int from b360.notifications where kind = 'payment' and user_id not in (t.u(3), t.u(5)) and org_id = o), 0, 'and nobody else');
  perform t.ok(not exists (select 1 from b360.notifications where kind = 'payment' and ref::text like '%5000%'), 'no amount goes into a notification');
  perform t.ok((select count(*) = 1 from b360.notifications where kind = 'approval' and user_id = t.u(8)), 'an expense above the threshold asks the other managers for approval');
  perform t.ok(not exists (select 1 from b360.notifications where kind = 'approval' and user_id = t.u(2)), 'the person who made the change is not asked');
  perform t.ok(exists (select 1 from b360.notifications where kind = 'meeting' and user_id = t.u(4)) and not exists (select 1 from b360.notifications where kind = 'meeting' and user_id = t.u(7)), 'a meeting tells the owners, not the contractor');
  perform t.eq((select count(*)::int from b360.notifications where kind = 'vote' and user_id = t.u(4)), 2, 'an open vote and a poll tell the owners');
  perform t.eq((select count(*)::int from b360.notifications where kind = 'maintenance' and user_id = t.u(8)), 2, 'an incident and a work order tell management');
  perform t.login(t.u(2)); perform b360.publish_statement(o, 'bc', 'U1', '2027-01', '{"dueMinor": 1}'); perform t.logout();
  perform t.ok(exists (select 1 from b360.notifications where kind = 'expense' and user_id = t.u(3)) and not exists (select 1 from b360.notifications where kind = 'expense' and user_id = t.u(4)), 'a statement tells its own unit only');
  insert into b360.book_versions(org_id, building_id, version, snapshot, sha256, committed_by) values (o, 'bc', 3, s || '{"payments": "broken"}', repeat('2', 64), t.u(2));
  perform t.ok(exists (select 1 from b360.server_audit where action = 'notify.failed' and org_id = o), 'a notification error is logged and does not block the ledger');
end $$;
