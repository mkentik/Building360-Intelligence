\set ON_ERROR_STOP on
\set QUIET on
-- Migration 11: quarantine of uploaded files, refusal, purge queue, retention. Uses the people of 91_connect.sql (company C, building bc).
select id as c from b360.orgs where name = 'Org C (synthetic)' \gset
select id as d from b360.orgs where name = 'Org D (synthetic)' \gset
select set_config('t.c', :'c', false), set_config('t.d', :'d', false) \gset
create function t.up(ch uuid, sha text, size int default 100) returns jsonb language plpgsql as $$ declare a jsonb; begin
  a := b360.connect_attach(ch, 'a.pdf', 'application/pdf', size, sha);
  insert into storage.objects(bucket_id, name, metadata) values ('b360-connect', a ->> 'path', jsonb_build_object('size', size, 'mimetype', 'application/pdf')); return a; end $$;
do $$ declare o uuid := current_setting('t.c')::uuid; dm uuid; a jsonb; b jsonb; c jsonb; r jsonb; m bigint; begin
  perform t.logout(); update b360.messages set body = body where false;
  perform t.login(t.u(4)); dm := b360.connect_open_direct(o, 'bc', t.u(2));
  a := t.up(dm, repeat('1', 64));
  perform t.eq((select count(*)::int from storage.objects where name = a ->> 'path'), 0, 'even the sender cannot open an unchecked file');
  perform t.throws(format('select b360.connect_scan_result(%L, repeat(''1'', 64), null)', a ->> 'id'), 'permission denied', 'a user cannot declare a file safe');
  perform t.throws('select b360.connect_scan_next()', 'permission denied', 'a user cannot call the worker functions');
  -- the worker checks
  perform t.worker();
  r := b360.connect_scan_next((a ->> 'id')::uuid);
  perform t.eq(r #>> '{0,path}', a ->> 'path', 'the worker gets the stored file');
  perform t.eq(b360.connect_scan_next((a ->> 'id')::uuid), '[]'::jsonb, 'a second worker does not get the same file at the same time');
  perform t.eq(b360.connect_scan_result((a ->> 'id')::uuid, repeat('1', 64), null), 'clean', 'a good file is released');
  perform t.eq(b360.connect_scan_result((a ->> 'id')::uuid, repeat('1', 64), 'ACTIVE'), 'clean', 'a verdict is final');
  perform t.login(t.u(4));
  perform t.throws(format('insert into storage.objects(bucket_id, name) values (''b360-connect'', %L)', a ->> 'path'), 'row-level security', 'a checked file cannot be stored again');
  m := (b360.connect_send(dm, gen_random_uuid(), 'Checked', array[(a ->> 'id')::uuid]) ->> 'id')::bigint;
  perform t.login(t.u(2));
  perform t.eq((select count(*)::int from storage.objects where name = a ->> 'path'), 1, 'the receiver can open the checked file');
  -- refused files
  perform t.login(t.u(4)); b := t.up(dm, repeat('2', 64)); c := t.up(dm, repeat('3', 64));
  perform t.worker();
  perform t.eq(b360.connect_scan_result((b ->> 'id')::uuid, repeat('9', 64), null), 'rejected', 'other bytes than declared are refused');
  perform t.eq(b360.connect_scan_result((c ->> 'id')::uuid, repeat('3', 64), 'ACTIVE'), 'rejected', 'active content is refused');
  perform t.eq(cardinality(b360.connect_purge_next()), 2, 'refused files wait for deletion');
  perform t.eq(b360.connect_purge_done(b360.connect_purge_next()), 0, 'the queue keeps a file that is still stored');
  perform t.login(t.u(4));
  perform t.throws(format('select b360.connect_send(%L, gen_random_uuid(), ''x'', array[%L]::uuid[])', dm, c ->> 'id'), 'ATTACHMENT_UNSAFE', 'a refused file cannot be sent');
  perform t.throws(format('insert into storage.objects(bucket_id, name) values (''b360-connect'', %L)', c ->> 'path'), 'row-level security', 'and not stored again');
  perform t.logout(); delete from storage.objects where name in (b ->> 'path', c ->> 'path');
  perform t.worker(); perform t.eq(b360.connect_purge_done(b360.connect_purge_next()), 2, 'after the deletion the queue is empty');
  perform t.logout();
  perform t.eq((select count(*)::int from b360.server_audit where action = 'connect.file_refused' and org_id = o), 2, 'every refusal is in the audit log');
  -- blocklist and files that cannot be checked
  insert into b360.file_blocklist(sha256, note) values (repeat('4', 64), 'synthetic');
  perform t.login(t.u(4)); perform t.throws(format('select b360.connect_attach(%L, ''a.pdf'', ''application/pdf'', 9, repeat(''4'', 64))', dm), 'ATTACHMENT_UNSAFE', 'a known harmful file is refused before the upload');
  b := t.up(dm, repeat('5', 64));
  perform t.logout(); update b360.connect_attachments set scans = 5, scan_at = now() - interval '5 minutes' where id = (b ->> 'id')::uuid;
  perform t.worker(); perform t.eq(b360.connect_scan_next(), '[]'::jsonb, 'after five failed tries a file is not offered again');
  perform t.eq(b360.connect_scan_state((b ->> 'id')::uuid), 'rejected', 'a file that could not be checked is refused');
  perform t.logout();
end $$;

-- Retention
do $$ declare o uuid := current_setting('t.c')::uuid; d uuid := current_setting('t.d')::uuid; dm uuid; old_ bigint; rep_ bigint; thread_ bigint; fresh_ bigint; other_ bigint; f uuid := gen_random_uuid(); od uuid; r jsonb; begin
  perform t.login(t.u(2)); r := b360.connect_retention_get(o, 'bc');
  perform t.ok(r ->> 'messageDays' is null and r ->> 'fileDays' is null and not (r ->> 'canChange')::boolean, 'without a decision nothing is deleted');
  perform t.throws(format('select b360.connect_retention_set(%L, 30, 30, false)', o), 'FORBIDDEN', 'a building manager cannot set the period');
  perform t.login(t.u(9)); perform t.throws(format('select b360.connect_retention_set(%L, 30, 30, false)', o), 'FORBIDDEN', 'another company cannot set the period');
  perform t.throws(format('select b360.connect_retention_get(%L, ''bc'')', o), 'FORBIDDEN', 'another company cannot read the period');
  perform t.login(t.u(4)); dm := b360.connect_open_direct(o, 'bc', t.u(2));
  perform t.logout();
  select id into od from b360.connect_channels where org_id = d and kind = 'building' limit 1;
  if od is null then perform t.login(t.u(9)); perform b360.connect_list(d, 'bc'); perform t.logout(); select id into od from b360.connect_channels where org_id = d limit 1; end if;
  insert into b360.messages(org_id, building_id, author, author_role, body, channel_id, created_at) values (o, 'bc', t.u(4), 'owner', 'old', dm, now() - interval '400 days') returning id into old_;
  insert into b360.messages(org_id, building_id, author, author_role, body, channel_id, created_at) values (o, 'bc', t.u(4), 'owner', 'reported', dm, now() - interval '400 days') returning id into rep_;
  insert into b360.messages(org_id, building_id, author, author_role, body, created_at) values (o, 'bc', t.u(2), 'manager', 'announcement', now() - interval '400 days') returning id into thread_;
  insert into b360.messages(org_id, building_id, author, author_role, body, channel_id) values (o, 'bc', t.u(4), 'owner', 'new', dm) returning id into fresh_;
  insert into b360.messages(org_id, building_id, author, author_role, body, channel_id, created_at) values (d, 'bc', t.u(9), 'manager', 'other company', od, now() - interval '400 days') returning id into other_;
  insert into b360.connect_reports(org_id, building_id, message_id, reporter, reason) values (o, 'bc', rep_, t.u(2), 'x');
  insert into b360.connect_attachments(id, org_id, building_id, channel_id, owner, name, mime, bytes, sha256, path, message_id, state, created_at) values (f, o, 'bc', dm, t.u(4), 'a.pdf', 'application/pdf', 1, repeat('6', 64), 'old/' || f, old_, 'clean', now() - interval '400 days');
  perform b360.connect_clean();
  perform t.eq((select count(*)::int from b360.messages where id in (old_, rep_, thread_, fresh_, other_)), 5, 'the nightly job deletes no message before an administrator decides');
  perform t.login(t.u(1)); perform t.throws(format('select b360.connect_retention_set(%L, 5, 30, false)', o), 'BAD_INPUT', 'less than 30 days is refused');
  perform b360.connect_retention_set(o, 365, 365, true); perform t.logout(); perform b360.connect_clean();
  perform t.ok(exists (select 1 from b360.messages where id = old_), 'a legal hold stops the deletion');
  perform t.login(t.u(1)); perform b360.connect_retention_set(o, 365, 365, false); perform t.logout(); perform b360.connect_clean();
  perform t.ok(not exists (select 1 from b360.messages where id = old_), 'an old channel message is deleted');
  perform t.ok(exists (select 1 from b360.connect_purge where path = 'old/' || f) and not exists (select 1 from b360.connect_attachments where id = f), 'its file goes to the deletion queue');
  perform t.ok(exists (select 1 from b360.messages where id = rep_), 'a message with an open report stays');
  perform t.ok(exists (select 1 from b360.messages where id = thread_), 'announcements and unit threads stay');
  perform t.ok(exists (select 1 from b360.messages where id = fresh_), 'new messages stay');
  perform t.ok(exists (select 1 from b360.messages where id = other_), 'the setting of one company does not touch another company');
  perform t.ok(exists (select 1 from b360.server_audit where action = 'connect.retention_run' and org_id = o and (detail ->> 'messages')::int = 1), 'the deletion is in the audit log, with counts only');
  perform t.throws(format('delete from b360.messages where id = %s', fresh_), 'append-only', 'outside the nightly job messages are still append-only');
  perform t.throws(format('update b360.messages set body = ''x'' where id = %s', fresh_), 'append-only', 'and never changed');
end $$;
