-- Building360 Connect, part 2: every stored file waits in quarantine until the server's worker has checked its content; retention periods.
-- The check itself is code (supabase/functions/connect-push/inspect.ts). This file makes sure that nobody can send or open an unchecked file.

alter table b360.connect_attachments add column state text not null default 'pending' check (state in ('pending', 'clean', 'rejected')),
  add column reason text, add column scan_at timestamptz, add column scans int not null default 0;
create index connect_attachments_pending on b360.connect_attachments (created_at) where state = 'pending';
create index connect_attachments_message on b360.connect_attachments (message_id);
-- Checksums of files that are known to be harmful. The project owner fills it in SQL.
create table b360.file_blocklist (sha256 text primary key check (sha256 ~ '^[0-9a-f]{64}$'), note text not null, added_at timestamptz not null default now());
-- Stored files that must be deleted. SQL cannot delete the bytes, so the worker does it through the Storage API and then clears the row.
create table b360.connect_purge (path text primary key, queued_at timestamptz not null default now());
-- No row = nothing is deleted. Deleting cannot be undone, so a company administrator turns it on.
create table b360.connect_retention (
  org_id uuid primary key references b360.orgs (id), message_days int check (message_days between 30 and 3650), file_days int check (file_days between 30 and 3650),
  hold boolean not null default false, set_by uuid not null, set_at timestamptz not null default now()
);
do $$ declare x text; begin
  foreach x in array array['file_blocklist', 'connect_purge', 'connect_retention'] loop
    execute format('alter table b360.%I enable row level security', x); execute format('alter table b360.%I force row level security', x);
    execute format('revoke all on b360.%I from public, anon, authenticated', x);
  end loop;
end $$;

create or replace function b360.connect_attach(p_channel uuid, p_name text, p_mime text, p_bytes bigint, p_sha256 text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel); me uuid := auth.uid(); v uuid := gen_random_uuid(); used bigint;
begin
  if p_mime is null or p_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then perform b360.fail('ATTACHMENT_TYPE', 'only JPEG, PNG, WebP and PDF', '22023'); end if;
  if p_bytes is null or p_bytes not between 1 and 5242880 then perform b360.fail('ATTACHMENT_SIZE', 'files up to 5 MB', '22023'); end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_name is null or char_length(p_name) not between 1 and 120 then perform b360.fail('BAD_INPUT', 'name and checksum are required', '22023'); end if;
  if exists (select 1 from b360.file_blocklist b where b.sha256 = p_sha256) then perform b360.fail('ATTACHMENT_UNSAFE', 'this file is known to be harmful', '22023'); end if;
  perform pg_advisory_xact_lock(hashtextextended('storage:' || c.org_id, 0));
  if (select count(*) from b360.connect_attachments where owner = me and message_id is null and created_at > now() - interval '1 day') >= 20 then perform b360.fail('RATE_LIMIT', 'too many unsent files', '54000'); end if;
  -- An unsent file whose upload never happened stops counting after a day.
  select coalesce(sum(x.bytes), 0) into used from b360.connect_attachments x where x.org_id = c.org_id and (x.message_id is not null or x.created_at > now() - interval '1 day' or exists (select 1 from storage.objects o where o.bucket_id = 'b360-connect' and o.name = x.path));
  if used + p_bytes > (b360.connect_limit(c.org_id)).storage_bytes then perform b360.fail('QUOTA_STORAGE', 'the file space of the company is full', '54000'); end if;
  insert into b360.connect_attachments(id, org_id, building_id, channel_id, owner, name, mime, bytes, sha256, path) values (v, c.org_id, c.building_id, c.id, me, p_name, p_mime, p_bytes, p_sha256, c.org_id || '/' || c.id || '/' || v);
  return jsonb_build_object('id', v, 'path', c.org_id || '/' || c.id || '/' || v);
end $$;
create or replace function b360.connect_file_put(p_path text) returns boolean language sql stable security definer set search_path = '' as $$
  select b360.is_aal2() and exists (select 1 from b360.connect_attachments a where a.path = p_path and a.owner = auth.uid() and a.message_id is null and a.state = 'pending' and b360.connect_in(a.channel_id, auth.uid()))
$$;
create or replace function b360.connect_file_get(p_path text) returns boolean language sql stable security definer set search_path = '' as $$
  select b360.is_aal2() and exists (select 1 from b360.connect_attachments a left join b360.connect_members s on s.channel_id = a.channel_id and s.user_id = auth.uid() where a.path = p_path and a.state = 'clean' and b360.connect_in(a.channel_id, auth.uid())
    and (a.owner = auth.uid() or (a.message_id > coalesce(s.joined_after, 0) and not exists (select 1 from b360.connect_hidden h where h.message_id = a.message_id)
      and not exists (select 1 from b360.connect_blocks b where b.org_id = a.org_id and b.user_id = auth.uid() and b.blocked = a.owner))))
$$;
create or replace function b360.connect_send(p_channel uuid, p_key uuid, p_body text, p_attachments uuid[] default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel); me uuid := auth.uid(); v_id bigint; v_roles text[]; a jsonb := '[]'; n int := coalesce(cardinality(p_attachments), 0);
begin
  if p_key is null then perform b360.fail('BAD_INPUT', 'a message key is required', '22023'); end if;
  perform pg_advisory_xact_lock(hashtextextended('connect:' || me, 0));
  select id into v_id from b360.messages where author = me and client_key = p_key;
  if v_id is not null then return jsonb_build_object('id', v_id, 'repeat', true); end if; -- a retry after a lost answer
  if p_body is null or char_length(p_body) > 4000 or (char_length(btrim(p_body)) = 0) then perform b360.fail('BAD_INPUT', 'a message has 1 to 4000 characters', '22023'); end if;
  if n > 5 then perform b360.fail('BAD_INPUT', 'at most 5 attachments', '22023'); end if;
  v_roles := b360.my_roles(c.org_id, c.building_id);
  if c.read_only and not (v_roles && b360.write_roles()) then perform b360.fail('READ_ONLY', 'this channel is read-only'); end if;
  if c.kind = 'direct' and exists (select 1 from b360.connect_members m where m.channel_id = c.id and m.user_id <> me and b360.connect_blocked(c.org_id, me, m.user_id)) then perform b360.fail('BLOCKED', 'messages between these persons are blocked'); end if;
  perform b360.connect_charge(c.org_id, me);
  if n > 0 then
    if exists (select 1 from b360.connect_attachments x where x.id = any (p_attachments) and x.owner = me and x.state = 'rejected') then perform b360.fail('ATTACHMENT_UNSAFE', 'the safety check refused a file', '22023'); end if;
    if exists (select 1 from b360.connect_attachments x where x.id = any (p_attachments) and x.owner = me and x.state = 'pending' and exists (select 1 from storage.objects o where o.bucket_id = 'b360-connect' and o.name = x.path)) then perform b360.fail('ATTACHMENT_PENDING', 'a file is not checked yet', '55000'); end if;
    -- The stored file must exist and match the declared size and type.
    select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'mime', x.mime, 'bytes', x.bytes, 'sha256', x.sha256, 'path', x.path)) into a from b360.connect_attachments x
      join storage.objects o on o.bucket_id = 'b360-connect' and o.name = x.path and (o.metadata ->> 'size')::bigint = x.bytes and o.metadata ->> 'mimetype' = x.mime
      where x.id = any (p_attachments) and x.owner = me and x.channel_id = c.id and x.message_id is null and x.state = 'clean';
    if coalesce(jsonb_array_length(a), 0) <> n then perform b360.fail('ATTACHMENT_MISSING', 'a file is missing or does not match its description', '22023'); end if;
  end if;
  insert into b360.messages(org_id, building_id, author, author_role, body, channel_id, client_key, attachments) values (c.org_id, c.building_id, me, v_roles[1], p_body, c.id, p_key, a) returning id into v_id;
  if n > 0 then update b360.connect_attachments set message_id = v_id where id = any (p_attachments); end if;
  insert into b360.connect_members(channel_id, user_id, last_read, last_delivered) values (c.id, me, v_id, v_id) on conflict (channel_id, user_id) do update set last_read = v_id, last_delivered = v_id;
  return jsonb_build_object('id', v_id, 'repeat', false);
end $$;
create or replace function b360.connect_msg(m b360.messages, p_me uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', m.id, 'channel', m.channel_id, 'author', m.author, 'authorRole', m.author_role, 'authorName', (select p.display_name from b360.connect_prefs p where p.user_id = m.author), 'at', m.created_at, 'key', case when m.author = p_me then m.client_key end, 'hidden', h.message_id is not null,
    'body', case when h.message_id is null then m.body else '' end, 'attachments', case when h.message_id is null then (select coalesce(jsonb_agg(e || jsonb_build_object('gone', not exists (select 1 from b360.connect_attachments x where x.id = (e ->> 'id')::uuid and x.state <> 'rejected')) order by i), '[]'::jsonb) from jsonb_array_elements(m.attachments) with ordinality q(e, i)) else '[]'::jsonb end)
  from (select 1) one left join b360.connect_hidden h on h.message_id = m.id
$$;
create or replace function b360.connect_kick() returns void language plpgsql security definer set search_path = '' as $$
declare c b360.connect_config;
begin
  select * into c from b360.connect_config;
  if c.push_url is null or not (exists (select 1 from b360.push_outbox where state in ('queued', 'sending') and next_at <= now()) or exists (select 1 from b360.connect_purge)
    or exists (select 1 from b360.connect_attachments a join storage.objects o on o.bucket_id = 'b360-connect' and o.name = a.path where a.state = 'pending' and coalesce(a.scan_at, a.created_at) < now() - interval '1 minute')) then return; end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3)' using c.push_url, '{}'::jsonb, jsonb_build_object('Content-Type', 'application/json', 'x-b360-worker', c.worker_secret);
exception when others then raise warning 'connect kick failed: %', sqlstate; -- the minute job tries again
end $$;
-- ---------- the check ----------
-- Gives stored, unchecked files to the worker. A file that could not be checked five times is refused (fail closed).
create function b360.connect_scan_next(p_id uuid default null, p_limit int default 5) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  with gone as (update b360.connect_attachments a set state = 'rejected', reason = 'UNCHECKED' where a.state = 'pending' and a.scans >= 5 and a.scan_at < now() - interval '1 minute' returning a.path)
  insert into b360.connect_purge(path) select path from gone on conflict do nothing;
  with due as (select a.id from b360.connect_attachments a join storage.objects o on o.bucket_id = 'b360-connect' and o.name = a.path
      where a.state = 'pending' and a.scans < 5 and (p_id is null or a.id = p_id) and (a.scan_at is null or a.scan_at < now() - interval '1 minute') order by a.created_at limit least(p_limit, 20) for update of a skip locked),
  up as (update b360.connect_attachments a set scan_at = now(), scans = a.scans + 1 from due where a.id = due.id returning a.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'path', path, 'mime', mime, 'bytes', bytes, 'sha256', sha256)), '[]'::jsonb) into r from up;
  return r;
end $$;
-- p_sha256 is the checksum of the bytes that the worker read. It must be the one that the sender declared.
create function b360.connect_scan_result(p_id uuid, p_sha256 text, p_reason text) returns text language plpgsql security definer set search_path = '' as $$
declare a b360.connect_attachments; v text := p_reason;
begin
  select * into a from b360.connect_attachments where id = p_id for update;
  if a.id is null then return null; end if;
  if a.state <> 'pending' then return a.state; end if;
  if v is null and p_sha256 is distinct from a.sha256 then v := 'CHANGED'; end if;
  if v is null and exists (select 1 from b360.file_blocklist b where b.sha256 = a.sha256) then v := 'KNOWN_BAD'; end if;
  update b360.connect_attachments set state = case when v is null then 'clean' else 'rejected' end, reason = v where id = p_id;
  if v is not null then
    insert into b360.connect_purge(path) values (a.path) on conflict do nothing;
    insert into b360.server_audit(org_id, building_id, actor, action, detail) values (a.org_id, a.building_id, a.owner, 'connect.file_refused', jsonb_build_object('attachment', a.id, 'reason', v));
  end if;
  return case when v is null then 'clean' else 'rejected' end;
end $$;
create function b360.connect_scan_state(p_id uuid) returns text language sql stable security definer set search_path = '' as $$ select state from b360.connect_attachments where id = p_id $$;
create function b360.connect_purge_next(p_limit int default 100) returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(path), '{}') from (select path from b360.connect_purge order by queued_at limit least(p_limit, 100)) q
$$;
-- Clears only what is really gone from the storage.
create function b360.connect_purge_done(p_paths text[]) returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from b360.connect_purge p where p.path = any (p_paths) and not exists (select 1 from storage.objects o where o.bucket_id = 'b360-connect' and o.name = p.path);
  get diagnostics n = row_count; return n;
end $$;

-- ---------- retention ----------
create function b360.connect_retention_get(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform b360.connect_gate(p_org, p_building);
  return (select jsonb_build_object('messageDays', r.message_days, 'fileDays', r.file_days, 'hold', coalesce(r.hold, false), 'canChange', b360.is_org_admin(p_org)) from (select 1) one left join b360.connect_retention r on r.org_id = p_org);
end $$;
create function b360.connect_retention_set(p_org uuid, p_message_days int, p_file_days int, p_hold boolean) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not b360.is_org_admin(p_org) then perform b360.fail('FORBIDDEN', 'company administrator with two-step sign-in required'); end if;
  if p_message_days not between 30 and 3650 or p_file_days not between 30 and 3650 or p_hold is null then perform b360.fail('BAD_INPUT', '30 to 3650 days, or empty to keep', '22023'); end if;
  insert into b360.connect_retention(org_id, message_days, file_days, hold, set_by) values (p_org, p_message_days, p_file_days, p_hold, auth.uid())
    on conflict (org_id) do update set message_days = excluded.message_days, file_days = excluded.file_days, hold = excluded.hold, set_by = excluded.set_by, set_at = now();
  insert into b360.server_audit(org_id, actor, action, detail) values (p_org, auth.uid(), 'connect.retention', jsonb_build_object('messageDays', p_message_days, 'fileDays', p_file_days, 'hold', p_hold));
end $$;
-- Messages stay append-only for everybody. The only exception is the nightly retention job, and only for channel messages:
-- the building threads and announcements (channel_id is null) are part of the building's record and are never deleted.
create function b360.messages_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and old.channel_id is not null and current_setting('b360.retention', true) = 'on' then return old; end if;
  raise exception 'b360: % is append-only', tg_table_name using errcode = '42501';
end $$;
drop trigger messages_append_only on b360.messages;
create trigger messages_append_only before update or delete on b360.messages for each row execute function b360.messages_guard();

create or replace function b360.connect_clean() returns void language plpgsql security definer set search_path = '' as $$
declare r b360.connect_retention; ids bigint[]; m int; f int;
begin
  delete from b360.notifications where created_at < now() - interval '180 days' or read_at < now() - interval '90 days';
  delete from b360.push_outbox where created_at < now() - interval '30 days';
  delete from b360.connect_usage where day < current_date - 400;
  -- Files that were never sent, and refused files.
  with x as (delete from b360.connect_attachments where message_id is null and created_at < now() - interval '2 days' returning path) insert into b360.connect_purge(path) select path from x on conflict do nothing;
  for r in select * from b360.connect_retention where not hold loop
    f := 0; m := 0;
    -- A message with an open report stays, with its files, until the report is decided and the period has passed again.
    if r.file_days is not null then
      with x as (delete from b360.connect_attachments a where a.org_id = r.org_id and a.message_id is not null and a.created_at < now() - make_interval(days => r.file_days)
        and not exists (select 1 from b360.connect_reports q where q.message_id = a.message_id and (q.status = 'open' or q.decided_at > now() - make_interval(days => r.file_days))) returning path),
      y as (insert into b360.connect_purge(path) select path from x on conflict do nothing) select count(*) into f from x;
    end if;
    if r.message_days is not null then
      select array_agg(g.id) into ids from b360.messages g where g.org_id = r.org_id and g.channel_id is not null and g.created_at < now() - make_interval(days => r.message_days)
        and not exists (select 1 from b360.connect_reports q where q.message_id = g.id and (q.status = 'open' or q.decided_at > now() - make_interval(days => r.message_days)));
      if ids is not null then
        with x as (delete from b360.connect_attachments where message_id = any (ids) returning path) insert into b360.connect_purge(path) select path from x on conflict do nothing;
        delete from b360.connect_hidden where message_id = any (ids); delete from b360.connect_reports where message_id = any (ids);
        perform set_config('b360.retention', 'on', true);
        delete from b360.messages where id = any (ids); get diagnostics m = row_count;
        perform set_config('b360.retention', 'off', true);
      end if;
    end if;
    if m + f > 0 then insert into b360.server_audit(org_id, action, detail) values (r.org_id, 'connect.retention_run', jsonb_build_object('messages', m, 'files', f)); end if;
  end loop;
end $$;

revoke execute on all functions in schema b360 from public, anon;
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'b360'::regnamespace and p.proname in ('connect_retention_get', 'connect_retention_set') loop execute format('grant execute on function %s to authenticated', f); end loop;
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'b360'::regnamespace and p.proname in ('connect_scan_next', 'connect_scan_result', 'connect_scan_state', 'connect_purge_next', 'connect_purge_done') loop execute format('grant execute on function %s to service_role', f); end loop;
end $$;
