-- Building360 Connect. Extends the message table and functions of migration 4: channels, private and group messages, attachments,
-- receipts, mute, block, report, search, notifications, preferences and push delivery.
-- Rules: clients have no table access; every read and write goes through a function that checks the signed-in person, the second
-- sign-in step and an active membership. Management cannot read private channels. A moderator sees one message, after a report.
-- Realtime carries a "sync now" hint only, never text. Push text is generic unless the receiver turned previews on.

create table b360.connect_channels (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null, building_id text not null,
  kind text not null check (kind in ('direct', 'group', 'building', 'service')),
  name text check (name is null or char_length(name) between 1 and 80),
  key text,                                          -- one direct channel per pair, one building channel per building
  read_only boolean not null default false,
  created_by uuid not null, created_at timestamptz not null default now(),
  foreign key (org_id, building_id) references b360.buildings (org_id, id),
  unique (org_id, building_id, key)
);
create table b360.connect_members (
  channel_id uuid not null references b360.connect_channels (id), user_id uuid not null references auth.users (id) on delete cascade,
  joined_after bigint not null default 0,            -- messages before joining stay hidden
  left_at timestamptz, last_read bigint not null default 0, last_delivered bigint not null default 0, muted_until timestamptz,
  primary key (channel_id, user_id)
);
create index connect_members_user on b360.connect_members (user_id);

alter table b360.messages add column channel_id uuid references b360.connect_channels (id), add column client_key uuid,
  add column priority text not null default 'normal' check (priority in ('normal', 'emergency')), add column attachments jsonb not null default '[]'::jsonb;
create unique index messages_client_key on b360.messages (author, client_key) where client_key is not null;
create index messages_channel on b360.messages (channel_id, id) where channel_id is not null;
create index messages_author_time on b360.messages (author, created_at);

create table b360.connect_attachments (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, building_id text not null,
  channel_id uuid not null references b360.connect_channels (id), owner uuid not null, name text not null, mime text not null,
  bytes bigint not null check (bytes > 0), sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'), path text not null unique,
  message_id bigint references b360.messages (id), created_at timestamptz not null default now()
);
create index connect_attachments_org on b360.connect_attachments (org_id);
create table b360.connect_blocks (org_id uuid not null, user_id uuid not null, blocked uuid not null, created_at timestamptz not null default now(), primary key (org_id, user_id, blocked), check (user_id <> blocked));
create table b360.connect_reports (
  id bigint generated always as identity primary key, org_id uuid not null, building_id text not null, message_id bigint not null references b360.messages (id),
  reporter uuid not null, reason text not null check (char_length(reason) between 1 and 500), status text not null default 'open' check (status in ('open', 'upheld', 'dismissed')),
  decided_by uuid, decided_at timestamptz, note text, created_at timestamptz not null default now(), unique (message_id, reporter)
);
create table b360.connect_hidden (message_id bigint primary key references b360.messages (id), by_user uuid not null, at timestamptz not null default now());
create table b360.connect_prefs (
  user_id uuid primary key references auth.users (id) on delete cascade, off text[] not null default '{}', quiet_from time, quiet_to time, tz text not null default 'Europe/Athens',
  preview boolean not null default false, visible boolean not null default false, display_name text check (display_name is null or char_length(display_name) between 1 and 60), lang text not null default 'el' check (lang in ('el', 'en'))
);
create table b360.notifications (
  id bigint generated always as identity primary key, user_id uuid not null references auth.users (id) on delete cascade, org_id uuid not null, building_id text not null,
  kind text not null check (kind in ('message', 'expense', 'payment', 'approval', 'meeting', 'vote', 'maintenance', 'emergency')),
  ref jsonb not null default '{}'::jsonb, dedupe text not null, created_at timestamptz not null default now(), read_at timestamptz, unique (user_id, dedupe)
);
create index notifications_user on b360.notifications (user_id, id desc);
create table b360.push_devices (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id) on delete cascade, platform text not null check (platform in ('webpush', 'fcm')),
  endpoint text not null unique check (char_length(endpoint) <= 2000), p256dh text, auth text, label text, created_at timestamptz not null default now(), revoked_at timestamptz,
  check (platform <> 'webpush' or (p256dh is not null and auth is not null))
);
create index push_devices_user on b360.push_devices (user_id) where revoked_at is null;
create table b360.push_outbox (
  id uuid primary key default gen_random_uuid(), notification_id bigint not null references b360.notifications (id) on delete cascade, device_id uuid not null references b360.push_devices (id) on delete cascade,
  org_id uuid not null, building_id text not null, state text not null default 'queued' check (state in ('queued', 'sending', 'sent', 'delivered', 'failed', 'expired', 'dropped')),
  attempts int not null default 0, next_at timestamptz not null default now(), last_code int, ack uuid not null default gen_random_uuid() unique,
  created_at timestamptz not null default now(), sent_at timestamptz, delivered_at timestamptz, unique (notification_id, device_id)
);
create index push_outbox_due on b360.push_outbox (next_at) where state in ('queued', 'sending');
create index push_outbox_building on b360.push_outbox (org_id, building_id);
-- Cost protection. Defaults fit the free tier. Only the project owner changes them, in SQL.
create table b360.connect_limits (org_id uuid primary key references b360.orgs (id), messages_per_day int not null, push_per_day int not null, storage_bytes bigint not null);
create table b360.connect_usage (org_id uuid not null, day date not null, messages int not null default 0, pushes int not null default 0, primary key (org_id, day));
create table b360.connect_config (one boolean primary key default true check (one), push_url text, worker_secret text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), vapid_public text, vapid_private jsonb, contact text not null default 'mailto:push@example.invalid');
insert into b360.connect_config default values;

do $$ declare x text; begin
  foreach x in array array['connect_channels','connect_members','connect_attachments','connect_blocks','connect_reports','connect_hidden','connect_prefs','notifications','push_devices','push_outbox','connect_limits','connect_usage','connect_config'] loop
    execute format('alter table b360.%I enable row level security', x); execute format('alter table b360.%I force row level security', x);
    execute format('revoke all on b360.%I from public, anon, authenticated', x);
  end loop;
end $$;

-- ---------- people and access ----------
create function b360.roles_of(p_user uuid, p_org uuid, p_building text) returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct m.role), '{}'::text[]) from b360.memberships m
  where m.user_id = p_user and m.org_id = p_org and (m.building_id is null or m.building_id = p_building)
    and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date)
$$;
create function b360.users_with(p_org uuid, p_building text, p_roles text[], p_unit text default null) returns setof uuid language sql stable security definer set search_path = '' as $$
  select distinct m.user_id from b360.memberships m
  where m.org_id = p_org and (m.building_id is null or m.building_id = p_building) and m.role = any (p_roles) and (p_unit is null or m.unit = p_unit)
    and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date)
$$;
create function b360.connect_gate(p_org uuid, p_building text) returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if cardinality(b360.my_roles(p_org, p_building)) = 0 then perform b360.fail('FORBIDDEN', 'no access to this building'); end if;
  return auth.uid();
end $$;
-- True when the person may read the channel now. Losing the building membership ends the access at once.
create function b360.connect_in(p_channel uuid, p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from b360.connect_channels c where c.id = p_channel and case c.kind
    when 'building' then b360.roles_of(p_user, c.org_id, c.building_id) && array['org_admin','manager','deputy','treasurer','auditor','owner','tenant','committee_voter']
    else cardinality(b360.roles_of(p_user, c.org_id, c.building_id)) > 0 and exists (select 1 from b360.connect_members m where m.channel_id = c.id and m.user_id = p_user and m.left_at is null) end)
$$;
create function b360.connect_people_of(p_channel uuid) returns setof uuid language sql stable security definer set search_path = '' as $$
  select u from b360.connect_channels c cross join lateral (
    select x as u from b360.users_with(c.org_id, c.building_id, array['org_admin','manager','deputy','treasurer','auditor','owner','tenant','committee_voter']) x where c.kind = 'building'
    union select m.user_id from b360.connect_members m where c.kind <> 'building' and m.channel_id = c.id and m.left_at is null) q
  where c.id = p_channel and b360.connect_in(p_channel, u)
$$;
create function b360.connect_channel(p_channel uuid) returns b360.connect_channels language plpgsql stable security definer set search_path = '' as $$
declare c b360.connect_channels;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  select * into c from b360.connect_channels where id = p_channel;
  -- The same answer for "does not exist" and "not yours", so ids cannot be probed.
  if c.id is null or not b360.connect_in(p_channel, auth.uid()) then perform b360.fail('FORBIDDEN', 'not a member of this channel'); end if;
  return c;
end $$;
create function b360.connect_blocked(p_org uuid, a uuid, b uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from b360.connect_blocks x where x.org_id = p_org and ((x.user_id = a and x.blocked = b) or (x.user_id = b and x.blocked = a)))
$$;
-- Residents find management always, and other residents only when those chose to be visible.
create function b360.connect_can_see(p_org uuid, p_building text, p_me uuid, p_other uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select p_me <> p_other and cardinality(b360.roles_of(p_other, p_org, p_building)) > 0 and not b360.connect_blocked(p_org, p_me, p_other)
    and (b360.roles_of(p_me, p_org, p_building) && b360.read_roles() or b360.roles_of(p_other, p_org, p_building) && b360.write_roles()
      or exists (select 1 from b360.connect_prefs p where p.user_id = p_other and p.visible))
$$;
create function b360.connect_people(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('userId', u.id, 'name', (select p.display_name from b360.connect_prefs p where p.user_id = u.id), 'roles', b360.roles_of(u.id, p_org, p_building),
      'units', (select coalesce(jsonb_agg(distinct m.unit), '[]'::jsonb) from b360.memberships m where m.user_id = u.id and m.org_id = p_org and m.building_id = p_building and m.unit is not null and m.revoked_at is null and m.valid_from <= current_date and (m.valid_to is null or m.valid_to > current_date)),
      'blocked', exists (select 1 from b360.connect_blocks b where b.org_id = p_org and b.user_id = me and b.blocked = u.id)) order by u.id)
    from (select distinct m.user_id as id from b360.memberships m where m.org_id = p_org and (m.building_id is null or m.building_id = p_building)) u
    where b360.connect_can_see(p_org, p_building, me, u.id) or exists (select 1 from b360.connect_blocks b where b.org_id = p_org and b.user_id = me and b.blocked = u.id)
       or (u.id <> me and exists (select 1 from b360.connect_members a join b360.connect_members z using (channel_id) join b360.connect_channels c on c.id = channel_id
             where c.kind <> 'building' and c.org_id = p_org and c.building_id = p_building and a.user_id = me and z.user_id = u.id and a.left_at is null and z.left_at is null))), '[]'::jsonb);
end $$;

-- ---------- limits ----------
create function b360.connect_limit(p_org uuid) returns b360.connect_limits language sql stable security definer set search_path = '' as $$
  select coalesce((select l from b360.connect_limits l where l.org_id = p_org), row(p_org, 2000, 5000, 104857600)::b360.connect_limits)
$$;
create function b360.connect_charge(p_org uuid, p_user uuid) returns void language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform pg_advisory_xact_lock(hashtextextended('connect:' || p_user, 0));
  if (select count(*) from b360.messages m where m.author = p_user and m.created_at > now() - interval '1 minute') >= 20 then perform b360.fail('RATE_LIMIT', 'at most 20 messages a minute', '54000'); end if;
  insert into b360.connect_usage(org_id, day, messages) values (p_org, current_date, 1) on conflict (org_id, day) do update set messages = b360.connect_usage.messages + 1 returning messages into n;
  if n > (b360.connect_limit(p_org)).messages_per_day then perform b360.fail('QUOTA_MESSAGES', 'the daily message limit of the company is reached', '54000'); end if;
end $$;

-- ---------- channels ----------
create function b360.connect_open_direct(p_org uuid, p_building text, p_user uuid) returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); k text := 'd:' || least(me, p_user) || ':' || greatest(me, p_user); v uuid;
begin
  select id into v from b360.connect_channels where org_id = p_org and building_id = p_building and key = k;
  if v is not null and not b360.connect_blocked(p_org, me, p_user) then return v; end if;
  if not b360.connect_can_see(p_org, p_building, me, p_user) then perform b360.fail('FORBIDDEN', 'this person cannot be contacted'); end if;
  insert into b360.connect_channels(org_id, building_id, kind, key, created_by) values (p_org, p_building, 'direct', k, me) on conflict (org_id, building_id, key) do update set key = excluded.key returning id into v;
  insert into b360.connect_members(channel_id, user_id) values (v, me), (v, p_user) on conflict do nothing;
  return v;
end $$;
create function b360.connect_create(p_org uuid, p_building text, p_kind text, p_name text, p_members uuid[], p_read_only boolean default false) returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); v uuid; u uuid; mgmt boolean := b360.my_roles(p_org, p_building) && b360.write_roles();
begin
  if p_kind is null or p_kind not in ('group', 'service') then perform b360.fail('BAD_INPUT', 'group or service', '22023'); end if;
  if p_kind = 'service' and not mgmt then perform b360.fail('FORBIDDEN', 'only management opens a service channel'); end if;
  if b360.my_roles(p_org, p_building) <@ array['contractor'] then perform b360.fail('FORBIDDEN', 'contractors join channels, they do not open them'); end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then perform b360.fail('BAD_INPUT', 'a name has 1 to 80 characters', '22023'); end if;
  if coalesce(cardinality(p_members), 0) not between 1 and 200 then perform b360.fail('BAD_INPUT', '1 to 200 members', '22023'); end if;
  if (select count(*) from b360.connect_channels where created_by = me and created_at > now() - interval '1 day') >= 20 then perform b360.fail('RATE_LIMIT', 'at most 20 new channels a day', '54000'); end if;
  foreach u in array p_members loop if u is null or (u <> me and not b360.connect_can_see(p_org, p_building, me, u)) then perform b360.fail('FORBIDDEN', 'one of the members cannot be added'); end if; end loop;
  insert into b360.connect_channels(org_id, building_id, kind, name, read_only, created_by) values (p_org, p_building, p_kind, btrim(p_name), coalesce(p_read_only, false) and mgmt, me) returning id into v;
  insert into b360.connect_members(channel_id, user_id) select v, x from (select unnest(p_members) x union select me) q on conflict do nothing;
  return v;
end $$;
create function b360.connect_add(p_channel uuid, p_user uuid) returns void language plpgsql security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel);
begin
  if c.kind not in ('group', 'service') or c.created_by <> auth.uid() then perform b360.fail('FORBIDDEN', 'only the person who opened the channel adds members'); end if;
  if not b360.connect_can_see(c.org_id, c.building_id, auth.uid(), p_user) then perform b360.fail('FORBIDDEN', 'this person cannot be added'); end if;
  if (select count(*) from b360.connect_members where channel_id = p_channel and left_at is null) >= 200 then perform b360.fail('BAD_INPUT', 'at most 200 members', '22023'); end if;
  insert into b360.connect_members(channel_id, user_id, joined_after, last_read, last_delivered) select p_channel, p_user, x, x, x from (select coalesce(max(id), 0) x from b360.messages where channel_id = p_channel) q
    on conflict (channel_id, user_id) do update set left_at = null, joined_after = excluded.joined_after where b360.connect_members.left_at is not null;
end $$;
create function b360.connect_remove(p_channel uuid, p_user uuid) returns void language plpgsql security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel);
begin
  if c.kind not in ('group', 'service') or (p_user <> auth.uid() and c.created_by <> auth.uid()) then perform b360.fail('FORBIDDEN', 'you can leave; only the person who opened the channel removes others'); end if;
  update b360.connect_members set left_at = now() where channel_id = p_channel and user_id = p_user;
end $$;

create function b360.connect_msg(m b360.messages, p_me uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', m.id, 'channel', m.channel_id, 'author', m.author, 'authorRole', m.author_role, 'authorName', (select p.display_name from b360.connect_prefs p where p.user_id = m.author), 'at', m.created_at, 'key', case when m.author = p_me then m.client_key end, 'hidden', h.message_id is not null,
    'body', case when h.message_id is null then m.body else '' end, 'attachments', case when h.message_id is null then m.attachments else '[]'::jsonb end)
  from (select 1) one left join b360.connect_hidden h on h.message_id = m.id
$$;
-- Everything the list screen needs. Receipts are positions: a message is read by a member when its id <= read.
create function b360.connect_list(p_org uuid, p_building text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building);
begin
  if b360.my_roles(p_org, p_building) && array['org_admin','manager','deputy','treasurer','auditor','owner','tenant','committee_voter'] then
    insert into b360.connect_channels(org_id, building_id, kind, key, created_by) values (p_org, p_building, 'building', 'building', me) on conflict (org_id, building_id, key) do nothing;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'name', c.name, 'readOnly', c.read_only, 'mine', c.created_by = me, 'mutedUntil', case when s.muted_until > now() then s.muted_until end,
      'unread', (select count(*) from b360.messages m where m.channel_id = c.id and m.id > greatest(coalesce(s.last_read, 0), coalesce(s.joined_after, 0)) and m.author <> me and not exists (select 1 from b360.connect_blocks b where b.org_id = p_org and b.user_id = me and b.blocked = m.author) and not exists (select 1 from b360.connect_hidden h where h.message_id = m.id)),
      'last', (select b360.connect_msg(m, me) from b360.messages m where m.channel_id = c.id and m.id > coalesce(s.joined_after, 0) and not exists (select 1 from b360.connect_blocks b where b.org_id = p_org and b.user_id = me and b.blocked = m.author) order by m.id desc limit 1),
      'members', (select coalesce(jsonb_agg(jsonb_build_object('userId', x.user_id, 'read', x.last_read, 'delivered', x.last_delivered)), '[]'::jsonb) from b360.connect_members x where x.channel_id = c.id and x.left_at is null and c.kind <> 'building'),
      'readers', case when c.kind = 'building' then (select coalesce(jsonb_agg(x.last_read), '[]'::jsonb) from b360.connect_members x where x.channel_id = c.id and x.user_id <> me) end) order by c.created_at)
    from b360.connect_channels c left join b360.connect_members s on s.channel_id = c.id and s.user_id = me
    where c.org_id = p_org and c.building_id = p_building and b360.connect_in(c.id, me)), '[]'::jsonb);
end $$;

-- ---------- messages ----------
create function b360.connect_history(p_channel uuid, p_before bigint default null, p_limit int default 50) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel); me uuid := auth.uid();
begin
  return coalesce((select jsonb_agg(b360.connect_msg(q::b360.messages, me) order by q.id) from (
    select m.* from b360.messages m where m.channel_id = c.id and (p_before is null or m.id < p_before)
      and m.id > coalesce((select joined_after from b360.connect_members where channel_id = c.id and user_id = me), 0)
      and not exists (select 1 from b360.connect_blocks b where b.org_id = c.org_id and b.user_id = me and b.blocked = m.author)
    order by m.id desc limit least(greatest(coalesce(p_limit, 50), 1), 100)) q), '[]'::jsonb);
end $$;
-- New messages of every channel after a position. Records that they reached a device of this person.
create function b360.connect_sync(p_org uuid, p_building text, p_after bigint) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); r jsonb; w uuid[]; u uuid;
begin
  with ch as (select c.id, coalesce(s.joined_after, 0) as j, case when c.kind = 'building' then null else coalesce(s.last_delivered, 0) end as d from b360.connect_channels c left join b360.connect_members s on s.channel_id = c.id and s.user_id = me where c.org_id = p_org and c.building_id = p_building and b360.connect_in(c.id, me)),
  ms as (select m, m.id > ch.d and m.author <> me as news from b360.messages m join ch on ch.id = m.channel_id where m.id > greatest(coalesce(p_after, 0), ch.j)
      and not exists (select 1 from b360.connect_blocks b where b.org_id = p_org and b.user_id = me and b.blocked = m.author) order by m.id limit 200),
  up as (insert into b360.connect_members(channel_id, user_id, last_delivered) select (m).channel_id, me, max((m).id) from ms group by 1
      on conflict (channel_id, user_id) do update set last_delivered = greatest(b360.connect_members.last_delivered, excluded.last_delivered))
  select coalesce(jsonb_agg(b360.connect_msg(m, me) order by (m).id), '[]'::jsonb), array_agg(distinct (m).author) filter (where news) into r, w from ms;
  foreach u in array coalesce(w, '{}') loop perform b360.connect_hint(u, 'read'); end loop; -- the writer sees "delivered" at once
  return r;
end $$;
create function b360.connect_send(p_channel uuid, p_key uuid, p_body text, p_attachments uuid[] default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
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
    -- The stored file must exist and match the declared size and type.
    select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'mime', x.mime, 'bytes', x.bytes, 'sha256', x.sha256, 'path', x.path)) into a from b360.connect_attachments x
      join storage.objects o on o.bucket_id = 'b360-connect' and o.name = x.path and (o.metadata ->> 'size')::bigint = x.bytes and o.metadata ->> 'mimetype' = x.mime
      where x.id = any (p_attachments) and x.owner = me and x.channel_id = c.id and x.message_id is null;
    if coalesce(jsonb_array_length(a), 0) <> n then perform b360.fail('ATTACHMENT_MISSING', 'a file is missing or does not match its description', '22023'); end if;
  end if;
  insert into b360.messages(org_id, building_id, author, author_role, body, channel_id, client_key, attachments) values (c.org_id, c.building_id, me, v_roles[1], p_body, c.id, p_key, a) returning id into v_id;
  if n > 0 then update b360.connect_attachments set message_id = v_id where id = any (p_attachments); end if;
  insert into b360.connect_members(channel_id, user_id, last_read, last_delivered) values (c.id, me, v_id, v_id) on conflict (channel_id, user_id) do update set last_read = v_id, last_delivered = v_id;
  return jsonb_build_object('id', v_id, 'repeat', false);
end $$;
create function b360.connect_read(p_channel uuid, p_upto bigint) returns void language plpgsql security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel); me uuid := auth.uid(); v bigint; old bigint; u uuid;
begin
  select max(id) into v from b360.messages where channel_id = c.id and id <= p_upto;
  if v is null then return; end if;
  select last_read into old from b360.connect_members where channel_id = c.id and user_id = me;
  if coalesce(old, 0) >= v then return; end if;
  insert into b360.connect_members(channel_id, user_id, last_read, last_delivered) values (c.id, me, v, v) on conflict (channel_id, user_id) do update set last_read = greatest(b360.connect_members.last_read, v), last_delivered = greatest(b360.connect_members.last_delivered, v);
  update b360.notifications set read_at = now() where user_id = me and kind = 'message' and read_at is null and ref ->> 'channel' = c.id::text and (ref ->> 'message')::bigint <= v;
  if c.kind <> 'building' then for u in select b360.connect_people_of(c.id) loop if u <> me then perform b360.connect_hint(u, 'read'); end if; end loop; end if;
end $$;
create function b360.connect_mute(p_channel uuid, p_until timestamptz) returns void language plpgsql security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel);
begin
  insert into b360.connect_members(channel_id, user_id, muted_until) values (c.id, auth.uid(), p_until) on conflict (channel_id, user_id) do update set muted_until = p_until;
end $$;
create function b360.connect_block(p_org uuid, p_building text, p_user uuid, p_on boolean) returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building);
begin
  if p_user = me or p_user is null then perform b360.fail('BAD_INPUT', 'choose another person', '22023'); end if;
  if p_on then insert into b360.connect_blocks(org_id, user_id, blocked) values (p_org, me, p_user) on conflict do nothing; else delete from b360.connect_blocks where org_id = p_org and user_id = me and blocked = p_user; end if;
end $$;
create function b360.connect_report(p_message bigint, p_reason text) returns bigint language plpgsql security definer set search_path = '' as $$
declare m b360.messages; v bigint; u uuid;
begin
  select * into m from b360.messages where id = p_message and channel_id is not null;
  if m.id is null then perform b360.fail('FORBIDDEN', 'not a member of this channel'); end if;
  perform b360.connect_channel(m.channel_id);
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then perform b360.fail('BAD_INPUT', 'a reason has 1 to 500 characters', '22023'); end if;
  insert into b360.connect_reports(org_id, building_id, message_id, reporter, reason) values (m.org_id, m.building_id, m.id, auth.uid(), btrim(p_reason)) on conflict (message_id, reporter) do nothing returning id into v;
  if v is not null then insert into b360.server_audit(org_id, building_id, actor, action, detail) values (m.org_id, m.building_id, auth.uid(), 'message.report', jsonb_build_object('report', v)); end if;
  return v;
end $$;
-- Moderation: management sees the reported message only. Nobody decides about their own message or their own report.
create function b360.connect_reports_list(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform b360.connect_gate(p_org, p_building);
  if not b360.has_role(p_org, p_building, b360.write_roles()) then perform b360.fail('FORBIDDEN', 'no role that may moderate'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'message', m.id, 'body', m.body, 'author', m.author, 'reason', r.reason, 'status', r.status, 'at', r.created_at) order by r.id desc)
    from b360.connect_reports r join b360.messages m on m.id = r.message_id where r.org_id = p_org and r.building_id = p_building), '[]'::jsonb);
end $$;
create function b360.connect_decide(p_report bigint, p_uphold boolean, p_note text) returns void language plpgsql security definer set search_path = '' as $$
declare r b360.connect_reports; m b360.messages;
begin
  select * into r from b360.connect_reports where id = p_report for update;
  if r.id is null or not b360.has_role(r.org_id, r.building_id, b360.write_roles()) then perform b360.fail('FORBIDDEN', 'no role that may moderate'); end if;
  select * into m from b360.messages where id = r.message_id;
  if auth.uid() in (m.author, r.reporter) then perform b360.fail('SELF_APPROVAL', 'another person must decide'); end if;
  if r.status <> 'open' then perform b360.fail('NOT_OPEN', 'already decided', '23514'); end if;
  update b360.connect_reports set status = case when p_uphold then 'upheld' else 'dismissed' end, decided_by = auth.uid(), decided_at = now(), note = left(p_note, 500) where id = r.id;
  if p_uphold then insert into b360.connect_hidden(message_id, by_user) values (m.id, auth.uid()) on conflict do nothing; end if;
  insert into b360.server_audit(org_id, building_id, actor, action, detail) values (r.org_id, r.building_id, auth.uid(), 'message.moderate', jsonb_build_object('report', r.id, 'upheld', p_uphold));
end $$;
create function b360.fold(p text) returns text language sql immutable set search_path = '' as $$ select translate(lower(p), 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩΆΈΉΊΌΎΏΪΫάέήίόύώϊϋΐΰς', 'αβγδεζηθικλμνξοπρστυφχψωαεηιουωιυαεηιουωιυιυσ') $$;
create function b360.connect_search(p_org uuid, p_building text, p_q text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := b360.connect_gate(p_org, p_building); q text := b360.fold(btrim(p_q));
begin
  if q is null or char_length(q) not between 2 and 100 then perform b360.fail('BAD_INPUT', 'search for 2 to 100 characters', '22023'); end if;
  return coalesce((select jsonb_agg(b360.connect_msg(x::b360.messages, me) order by x.id desc) from (
    select m.* from b360.messages m join b360.connect_channels c on c.id = m.channel_id left join b360.connect_members s on s.channel_id = c.id and s.user_id = me
    where c.org_id = p_org and c.building_id = p_building and b360.connect_in(c.id, me) and m.id > coalesce(s.joined_after, 0) and position(q in b360.fold(m.body)) > 0
      and not exists (select 1 from b360.connect_hidden h where h.message_id = m.id) and not exists (select 1 from b360.connect_blocks b where b.org_id = p_org and b.user_id = me and b.blocked = m.author)
    order by m.id desc limit 50) x), '[]'::jsonb);
end $$;

-- ---------- attachments (private bucket) ----------
create function b360.connect_attach(p_channel uuid, p_name text, p_mime text, p_bytes bigint, p_sha256 text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c b360.connect_channels := b360.connect_channel(p_channel); me uuid := auth.uid(); v uuid := gen_random_uuid(); used bigint;
begin
  if p_mime is null or p_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then perform b360.fail('ATTACHMENT_TYPE', 'only JPEG, PNG, WebP and PDF', '22023'); end if;
  if p_bytes is null or p_bytes not between 1 and 5242880 then perform b360.fail('ATTACHMENT_SIZE', 'files up to 5 MB', '22023'); end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_name is null or char_length(p_name) not between 1 and 120 then perform b360.fail('BAD_INPUT', 'name and checksum are required', '22023'); end if;
  perform pg_advisory_xact_lock(hashtextextended('storage:' || c.org_id, 0));
  if (select count(*) from b360.connect_attachments where owner = me and message_id is null and created_at > now() - interval '1 day') >= 20 then perform b360.fail('RATE_LIMIT', 'too many unsent files', '54000'); end if;
  -- An unsent file whose upload never happened stops counting after a day.
  select coalesce(sum(x.bytes), 0) into used from b360.connect_attachments x where x.org_id = c.org_id and (x.message_id is not null or x.created_at > now() - interval '1 day' or exists (select 1 from storage.objects o where o.bucket_id = 'b360-connect' and o.name = x.path));
  if used + p_bytes > (b360.connect_limit(c.org_id)).storage_bytes then perform b360.fail('QUOTA_STORAGE', 'the file space of the company is full', '54000'); end if;
  insert into b360.connect_attachments(id, org_id, building_id, channel_id, owner, name, mime, bytes, sha256, path) values (v, c.org_id, c.building_id, c.id, me, p_name, p_mime, p_bytes, p_sha256, c.org_id || '/' || c.id || '/' || v);
  return jsonb_build_object('id', v, 'path', c.org_id || '/' || c.id || '/' || v);
end $$;
create function b360.connect_file_put(p_path text) returns boolean language sql stable security definer set search_path = '' as $$
  select b360.is_aal2() and exists (select 1 from b360.connect_attachments a where a.path = p_path and a.owner = auth.uid() and a.message_id is null and b360.connect_in(a.channel_id, auth.uid()))
$$;
create function b360.connect_file_get(p_path text) returns boolean language sql stable security definer set search_path = '' as $$
  select b360.is_aal2() and exists (select 1 from b360.connect_attachments a left join b360.connect_members s on s.channel_id = a.channel_id and s.user_id = auth.uid() where a.path = p_path and b360.connect_in(a.channel_id, auth.uid())
    and (a.owner = auth.uid() or (a.message_id > coalesce(s.joined_after, 0) and not exists (select 1 from b360.connect_hidden h where h.message_id = a.message_id)
      and not exists (select 1 from b360.connect_blocks b where b.org_id = a.org_id and b.user_id = auth.uid() and b.blocked = a.owner))))
$$;
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types) values ('b360-connect', 'b360-connect', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']) on conflict (id) do nothing;
create policy b360_connect_put on storage.objects for insert to authenticated with check (bucket_id = 'b360-connect' and b360.connect_file_put(name));
create policy b360_connect_get on storage.objects for select to authenticated using (bucket_id = 'b360-connect' and b360.connect_file_get(name));

-- ---------- realtime ----------
-- One private topic per person. Clients can listen to their own topic only and cannot send.
create policy b360_connect_listen on realtime.messages for select to authenticated using (extension = 'broadcast' and (select realtime.topic()) = 'b360:user:' || (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2');
create function b360.connect_hint(p_user uuid, p_what text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('what', p_what), 'sync', 'b360:user:' || p_user, true);
exception when others then raise warning 'connect hint failed: %', sqlstate; -- the 15 s poll still brings the message
end $$;

-- ---------- notifications ----------
create function b360.quiet_end(p_from time, p_to time, p_tz text, p_now timestamptz) returns timestamptz language plpgsql stable set search_path = '' as $$
declare l timestamp := p_now at time zone p_tz; t time := l::time; e timestamp;
begin
  if p_from is null or p_to is null or p_from = p_to then return p_now; end if;
  if p_from < p_to then if t < p_from or t >= p_to then return p_now; end if; e := l::date + p_to;
  else if t < p_from and t >= p_to then return p_now; end if; e := (case when t >= p_from then l::date + 1 else l::date end) + p_to; end if;
  return e at time zone p_tz;
end $$;
create function b360.notify_user(p_user uuid, p_org uuid, p_building text, p_kind text, p_ref jsonb, p_dedupe text, p_push boolean default true) returns void language plpgsql security definer set search_path = '' as $$
declare v bigint; p b360.connect_prefs; at_ timestamptz := now(); n int; k int; v_over boolean := false;
begin
  insert into b360.notifications(user_id, org_id, building_id, kind, ref, dedupe) values (p_user, p_org, p_building, p_kind, p_ref, p_org || ':' || p_building || ':' || p_dedupe) on conflict (user_id, dedupe) do nothing returning id into v;
  if v is null then return; end if;
  if p_kind <> 'message' then perform b360.connect_hint(p_user, 'note'); end if;
  if not p_push then return; end if;
  select * into p from b360.connect_prefs where user_id = p_user;
  if p_kind <> 'emergency' then
    if p_kind = any (coalesce(p.off, '{}')) then return; end if;
    at_ := b360.quiet_end(p.quiet_from, p.quiet_to, coalesce(p.tz, 'Europe/Athens'), now());
  end if;
  select count(*) into k from b360.push_devices d where d.user_id = p_user and d.revoked_at is null;
  if k = 0 then return; end if;
  insert into b360.connect_usage(org_id, day, pushes) values (p_org, current_date, k) on conflict (org_id, day) do update set pushes = b360.connect_usage.pushes + k returning pushes into n;
  v_over := p_kind <> 'emergency' and n > (b360.connect_limit(p_org)).push_per_day;
  insert into b360.push_outbox(notification_id, device_id, org_id, building_id, next_at, state) select v, d.id, p_org, p_building, at_, case when v_over then 'dropped' else 'queued' end from b360.push_devices d where d.user_id = p_user and d.revoked_at is null;
end $$;
create function b360.on_message() returns trigger language plpgsql security definer set search_path = '' as $$
declare u uuid; c b360.connect_channels; everyone text[] := array['org_admin','manager','deputy','treasurer','auditor','owner','tenant','committee_voter'];
begin
  if new.channel_id is not null then
    for u in select b360.connect_people_of(new.channel_id) loop
      if u <> new.author and exists (select 1 from b360.connect_blocks b where b.org_id = new.org_id and b.user_id = u and b.blocked = new.author) then continue; end if;
      perform b360.connect_hint(u, 'message');
      if u <> new.author then
        perform b360.notify_user(u, new.org_id, new.building_id, 'message', jsonb_build_object('channel', new.channel_id, 'message', new.id), 'm' || new.id,
          not exists (select 1 from b360.connect_members m where m.channel_id = new.channel_id and m.user_id = u and m.muted_until > now()));
      end if;
    end loop;
  else
    for u in select b360.users_with(new.org_id, new.building_id, b360.write_roles()) union select b360.users_with(new.org_id, new.building_id, case when new.unit is null then everyone else array['owner', 'tenant'] end, new.unit) loop
      if u <> new.author then perform b360.notify_user(u, new.org_id, new.building_id, case when new.priority = 'emergency' then 'emergency' else 'message' end, jsonb_build_object('thread', coalesce(new.unit, ''), 'message', new.id), 'm' || new.id); perform b360.connect_hint(u, 'message'); end if;
    end loop;
  end if;
  return null;
end $$;
create trigger messages_notify after insert on b360.messages for each row execute function b360.on_message();
create function b360.on_statement() returns trigger language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  for u in select b360.users_with(new.org_id, new.building_id, array['owner', 'tenant'], new.unit) loop
    perform b360.notify_user(u, new.org_id, new.building_id, 'expense', jsonb_build_object('period', new.period), 's' || new.id); end loop;
  return null;
end $$;
create trigger statements_notify after insert on b360.statements for each row execute function b360.on_statement();
-- What changed between two versions of the building book. No amounts and no names go into a notification.
create function b360.on_book() returns trigger language plpgsql security definer set search_path = '' as $$
declare p jsonb; n jsonb := new.snapshot; x jsonb; u uuid; limit_ bigint; o jsonb;
begin
  select snapshot into p from b360.book_versions where org_id = new.org_id and building_id = new.building_id and version = new.version - 1;
  if p is null then return null; end if; -- the first version is an import, not news
  begin
    for x in select e from jsonb_array_elements(coalesce(n -> 'payments', '[]')) with ordinality q(e, i) where i > jsonb_array_length(coalesce(p -> 'payments', '[]')) loop
      for u in select b360.users_with(new.org_id, new.building_id, array['owner', 'tenant'], x ->> 'unit') loop perform b360.notify_user(u, new.org_id, new.building_id, 'payment', jsonb_build_object('unit', x ->> 'unit'), 'p' || (x ->> 'id')); end loop;
    end loop;
    limit_ := (n #>> '{approvalPolicy,thresholdMinor}')::bigint;
    for x in select e from jsonb_array_elements(coalesce(n -> 'expenses', '[]')) e where limit_ is not null and e ->> 'status' = 'draft' and (e ->> 'amountMinor')::bigint >= limit_ and coalesce(e -> 'approval', 'null'::jsonb) = 'null'::jsonb and not e ? 'sharedRef'
        and not exists (select 1 from jsonb_array_elements(coalesce(p -> 'expenses', '[]')) f where f ->> 'id' = e ->> 'id') loop
      for u in select b360.users_with(new.org_id, new.building_id, b360.write_roles()) loop if u <> new.committed_by then perform b360.notify_user(u, new.org_id, new.building_id, 'approval', jsonb_build_object('expense', x ->> 'id', 'period', x ->> 'period'), 'a' || (x ->> 'id')); end if; end loop;
    end loop;
    if jsonb_typeof(n #> '{ext,onboarding,pending}') = 'object' and (n #> '{ext,onboarding,pending}') is distinct from (p #> '{ext,onboarding,pending}') then
      for u in select b360.users_with(new.org_id, new.building_id, b360.write_roles()) loop if u <> new.committed_by then perform b360.notify_user(u, new.org_id, new.building_id, 'approval', '{"account": true}', 'acc' || new.version); end if; end loop;
    end if;
    for x in select e from jsonb_array_elements(coalesce(n #> '{ext,governance,assemblies}', '[]')) e where e ->> 'status' in ('convened', 'open') loop
      select f into o from jsonb_array_elements(coalesce(p #> '{ext,governance,assemblies}', '[]')) f where f ->> 'id' = x ->> 'id';
      if o ->> 'status' is distinct from x ->> 'status' then
        for u in select b360.users_with(new.org_id, new.building_id, b360.read_roles() || array['owner', 'committee_voter']) loop if u <> new.committed_by then
          perform b360.notify_user(u, new.org_id, new.building_id, case when x ->> 'status' = 'open' then 'vote' else 'meeting' end, jsonb_build_object('assembly', x ->> 'id', 'date', x ->> 'date'), 'g' || (x ->> 'id') || (x ->> 'status')); end if; end loop;
      end if;
    end loop;
    for x in select e from jsonb_array_elements(coalesce(n #> '{ext,community,polls}', '[]')) e where not exists (select 1 from jsonb_array_elements(coalesce(p #> '{ext,community,polls}', '[]')) f where f ->> 'id' = e ->> 'id') loop
      for u in select b360.users_with(new.org_id, new.building_id, b360.read_roles() || array['owner', 'tenant']) loop if u <> new.committed_by then perform b360.notify_user(u, new.org_id, new.building_id, 'vote', jsonb_build_object('poll', x ->> 'id'), 'q' || (x ->> 'id')); end if; end loop;
    end loop;
    for x in select e from jsonb_array_elements(coalesce(n #> '{ext,community,incidents}', '[]')) e loop
      o := null; select f into o from jsonb_array_elements(coalesce(p #> '{ext,community,incidents}', '[]')) f where f ->> 'id' = x ->> 'id';
      if o ->> 'status' is distinct from x ->> 'status' then
        for u in select b360.users_with(new.org_id, new.building_id, b360.write_roles()) loop if u <> new.committed_by then
          perform b360.notify_user(u, new.org_id, new.building_id, 'maintenance', jsonb_build_object('incident', x ->> 'id', 'status', x ->> 'status'), 'i' || (x ->> 'id') || ':' || new.version); end if; end loop;
      end if;
    end loop;
    for x in select e from jsonb_array_elements(coalesce(n #> '{ext,maintenance,workOrders}', '[]')) e loop
      o := null; select f into o from jsonb_array_elements(coalesce(p #> '{ext,maintenance,workOrders}', '[]')) f where f ->> 'id' = x ->> 'id';
      if o ->> 'status' is distinct from x ->> 'status' then
        for u in select b360.users_with(new.org_id, new.building_id, b360.write_roles()) loop if u <> new.committed_by then
          perform b360.notify_user(u, new.org_id, new.building_id, 'maintenance', jsonb_build_object('workOrder', x ->> 'id', 'status', x ->> 'status'), 'w' || (x ->> 'id') || ':' || new.version); end if; end loop;
      end if;
    end loop;
  exception when others then -- a notification must never block the ledger
    insert into b360.server_audit(org_id, building_id, actor, action, detail) values (new.org_id, new.building_id, new.committed_by, 'notify.failed', jsonb_build_object('version', new.version, 'state', sqlstate));
  end;
  return null;
end $$;
create trigger book_notify after insert on b360.book_versions for each row execute function b360.on_book();

create function b360.connect_notifications(p_limit int default 50) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'orgId', n.org_id, 'buildingId', n.building_id, 'ref', n.ref, 'at', n.created_at, 'read', n.read_at is not null) order by n.id desc)
    from (select * from b360.notifications x where x.user_id = auth.uid() and cardinality(b360.my_roles(x.org_id, x.building_id)) > 0 order by x.id desc limit least(greatest(coalesce(p_limit, 50), 1), 100)) n), '[]'::jsonb);
end $$;
create function b360.connect_notifications_read(p_upto bigint, p_only bigint default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  update b360.notifications set read_at = now() where user_id = auth.uid() and read_at is null and case when p_only is null then id <= p_upto else id = p_only end;
end $$;
create function b360.connect_prefs_get() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare p b360.connect_prefs;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  select * into p from b360.connect_prefs where user_id = auth.uid();
  return jsonb_build_object('off', coalesce(p.off, '{}'), 'quietFrom', to_char(p.quiet_from, 'HH24:MI'), 'quietTo', to_char(p.quiet_to, 'HH24:MI'), 'tz', coalesce(p.tz, 'Europe/Athens'), 'preview', coalesce(p.preview, false), 'visible', coalesce(p.visible, false), 'name', p.display_name, 'lang', coalesce(p.lang, 'el'));
end $$;
create function b360.connect_prefs_set(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare v_off text[] := array(select jsonb_array_elements_text(coalesce(p -> 'off', '[]')));
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if not (v_off <@ array['message', 'expense', 'payment', 'approval', 'meeting', 'vote', 'maintenance']) then perform b360.fail('BAD_INPUT', 'emergency notices cannot be turned off', '22023'); end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p ->> 'tz') then perform b360.fail('BAD_INPUT', 'unknown time zone', '22023'); end if;
  insert into b360.connect_prefs(user_id, off, quiet_from, quiet_to, tz, preview, visible, display_name, lang)
    values (auth.uid(), v_off, (p ->> 'quietFrom')::time, (p ->> 'quietTo')::time, p ->> 'tz', coalesce((p ->> 'preview')::boolean, false), coalesce((p ->> 'visible')::boolean, false), nullif(btrim(p ->> 'name'), ''), coalesce(p ->> 'lang', 'el'))
    on conflict (user_id) do update set off = excluded.off, quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to, tz = excluded.tz, preview = excluded.preview, visible = excluded.visible, display_name = excluded.display_name, lang = excluded.lang;
end $$;

-- ---------- push ----------
-- Only known push services: the sender must never become a tool for calling arbitrary addresses.
create function b360.push_host_ok(p text) returns boolean language sql immutable set search_path = '' as $$
  select p ~ '^https://(fcm\.googleapis\.com|jmt17\.google\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[^\s@\\]+$'
$$;
create function b360.connect_device_add(p_platform text, p_endpoint text, p_p256dh text, p_auth text, p_label text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if p_platform = 'webpush' then
    if p_endpoint is null or not b360.push_host_ok(p_endpoint) or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{22}$' then perform b360.fail('BAD_INPUT', 'not a valid push subscription', '22023'); end if;
  elsif p_platform is distinct from 'fcm' or coalesce(p_endpoint, '') !~ '^[A-Za-z0-9_:-]{20,500}$' then perform b360.fail('BAD_INPUT', 'not a valid device token', '22023'); end if;
  -- A device belongs to the person who signed in last. The previous person stops receiving on it.
  insert into b360.push_devices(user_id, platform, endpoint, p256dh, auth, label) values (auth.uid(), p_platform, p_endpoint, p_p256dh, p_auth, left(p_label, 80))
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, revoked_at = null returning id into v;
  update b360.push_outbox o set state = 'expired' from b360.notifications n where o.device_id = v and n.id = o.notification_id and n.user_id <> auth.uid() and o.state in ('queued', 'sending');
  update b360.push_devices set revoked_at = now() where user_id = auth.uid() and revoked_at is null and id not in (select id from b360.push_devices where user_id = auth.uid() and revoked_at is null order by (id = v) desc, created_at desc limit 10);
  return v;
end $$;
create function b360.connect_device_remove(p_endpoint text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  update b360.push_devices set revoked_at = now() where user_id = auth.uid() and endpoint = p_endpoint;
end $$;
create function b360.connect_push_key() returns text language sql stable security definer set search_path = '' as $$ select vapid_public from b360.connect_config $$;
create function b360.connect_worker(p_secret text) returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_secret is null or not exists (select 1 from b360.connect_config where sha256(convert_to(worker_secret, 'UTF8')) = sha256(convert_to(p_secret, 'UTF8'))) then perform b360.fail('FORBIDDEN', 'not the worker'); end if;
end $$;
-- The worker makes the key pair once. The private key stays in this table and in the worker's memory.
create function b360.connect_vapid(p_secret text, p_public text default null, p_private jsonb default null) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform b360.connect_worker(p_secret);
  if p_public is not null then update b360.connect_config set vapid_public = p_public, vapid_private = p_private where vapid_public is null; end if;
  return (select jsonb_build_object('public', vapid_public, 'private', vapid_private, 'contact', contact) from b360.connect_config);
end $$;
create function b360.connect_claim(p_secret text, p_fcm boolean default false, p_limit int default 50) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  perform b360.connect_worker(p_secret);
  -- No push for something already read, for a removed device, for a person who lost access, or older than a day.
  update b360.push_outbox o set state = 'expired' from b360.notifications n, b360.push_devices d
    where o.state in ('queued', 'sending') and n.id = o.notification_id and d.id = o.device_id and (n.read_at is not null or d.revoked_at is not null or greatest(o.created_at, o.next_at) < now() - interval '1 day' or cardinality(b360.roles_of(n.user_id, n.org_id, n.building_id)) = 0);
  update b360.push_outbox set state = 'failed' where state in ('queued', 'sending') and attempts >= 6 and next_at <= now();
  with due as (select o.id from b360.push_outbox o join b360.push_devices d on d.id = o.device_id where o.state in ('queued', 'sending') and o.next_at <= now() and (d.platform = 'webpush' or p_fcm) order by o.next_at limit least(p_limit, 100) for update of o skip locked),
  up as (update b360.push_outbox o set state = 'sending', attempts = o.attempts + 1, next_at = now() + interval '2 minutes' from due where o.id = due.id returning o.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', up.id, 'ack', up.ack, 'platform', d.platform, 'endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth, 'kind', n.kind, 'notification', n.id, 'ref', n.ref, 'orgId', n.org_id, 'buildingId', n.building_id, 'lang', coalesce(p.lang, 'el'),
    'preview', case when p.preview and n.kind = 'message' then (select left(m.body, 100) from b360.messages m where m.id = (n.ref ->> 'message')::bigint and not exists (select 1 from b360.connect_hidden h where h.message_id = m.id)) end)), '[]'::jsonb) into r
  from up join b360.push_devices d on d.id = up.device_id join b360.notifications n on n.id = up.notification_id left join b360.connect_prefs p on p.user_id = n.user_id;
  return r;
end $$;
create function b360.connect_result(p_secret text, p_id uuid, p_code int) returns void language plpgsql security definer set search_path = '' as $$
declare o b360.push_outbox;
begin
  perform b360.connect_worker(p_secret);
  select * into o from b360.push_outbox where id = p_id for update;
  if o.id is null then return; end if;
  if p_code between 200 and 299 then update b360.push_outbox set state = case when state = 'delivered' then state else 'sent' end, last_code = p_code, sent_at = now() where id = p_id;
  elsif p_code in (404, 410) then update b360.push_outbox set state = 'failed', last_code = p_code where id = p_id; update b360.push_devices set revoked_at = now() where id = o.device_id;
  elsif p_code = 0 or p_code = 429 or p_code >= 500 then update b360.push_outbox set state = case when attempts >= 6 then 'failed' else 'queued' end, last_code = p_code, next_at = now() + make_interval(mins => power(2, attempts)::int) where id = p_id and state = 'sending';
  else update b360.push_outbox set state = 'failed', last_code = p_code where id = p_id; end if;
end $$;
-- The device reports the arrival with a one-time random id. It proves delivery and gives access to nothing.
create function b360.connect_ack(p_ack uuid) returns void language sql security definer set search_path = '' as $$
  update b360.push_outbox set state = 'delivered', delivered_at = now() where ack = p_ack and delivered_at is null and created_at > now() - interval '7 days'
$$;
create function b360.connect_kick() returns void language plpgsql security definer set search_path = '' as $$
declare c b360.connect_config;
begin
  select * into c from b360.connect_config;
  if c.push_url is null or not exists (select 1 from b360.push_outbox where state in ('queued', 'sending') and next_at <= now()) then return; end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3)' using c.push_url, '{}'::jsonb, jsonb_build_object('Content-Type', 'application/json', 'x-b360-worker', c.worker_secret);
exception when others then raise warning 'connect kick failed: %', sqlstate; -- the minute job tries again
end $$;
create function b360.on_outbox() returns trigger language plpgsql security definer set search_path = '' as $$ begin perform b360.connect_kick(); return null; end $$;
create trigger push_outbox_kick after insert on b360.push_outbox for each statement execute function b360.on_outbox();
create function b360.connect_clean() returns void language sql security definer set search_path = '' as $$
  delete from b360.notifications where created_at < now() - interval '180 days' or read_at < now() - interval '90 days';
  delete from b360.push_outbox where created_at < now() - interval '30 days';
  delete from b360.connect_usage where day < current_date - 400;
$$;
create function b360.connect_stats(p_org uuid, p_building text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare l b360.connect_limits := b360.connect_limit(p_org);
begin
  perform b360.connect_gate(p_org, p_building);
  if not b360.has_role(p_org, p_building, b360.write_roles()) then perform b360.fail('FORBIDDEN', 'management only'); end if;
  return jsonb_build_object('push', (select coalesce(jsonb_object_agg(state, n), '{}') from (select state, count(*) n from b360.push_outbox where org_id = p_org and building_id = p_building group by 1) q),
    'failures', (select coalesce(jsonb_agg(jsonb_build_object('code', last_code, 'kind', kind, 'count', n)), '[]') from (select o.last_code, x.kind, count(*) n from b360.push_outbox o join b360.notifications x on x.id = o.notification_id where o.org_id = p_org and o.building_id = p_building and o.state in ('failed', 'dropped') group by 1, 2) q),
    'messagesToday', (select coalesce(max(messages), 0) from b360.connect_usage where org_id = p_org and day = current_date), 'messagesLimit', l.messages_per_day,
    'pushesToday', (select coalesce(max(pushes), 0) from b360.connect_usage where org_id = p_org and day = current_date), 'pushesLimit', l.push_per_day,
    'storageBytes', (select coalesce(sum(bytes), 0) from b360.connect_attachments where org_id = p_org and message_id is not null), 'storageLimit', l.storage_bytes);
end $$;

-- ---------- the functions of migration 4, extended ----------
drop function b360.post_message(uuid, text, text, text);
create function b360.post_message(p_org uuid, p_building text, p_unit text, p_body text, p_key uuid default null, p_priority text default 'normal') returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_role text; v_id bigint; v_roles text[]; v_units text[];
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  if p_body is null or char_length(btrim(p_body)) = 0 or char_length(p_body) > 4000 then perform b360.fail('BAD_INPUT', 'a message has 1 to 4000 characters', '22023'); end if;
  if p_priority is null or p_priority not in ('normal', 'emergency') then perform b360.fail('BAD_INPUT', 'priority is normal or emergency', '22023'); end if;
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
  if p_priority = 'emergency' and not (v_roles && b360.write_roles() and p_unit is null) then perform b360.fail('FORBIDDEN', 'only management sends an emergency notice, to the whole building'); end if;
  perform pg_advisory_xact_lock(hashtextextended('connect:' || auth.uid(), 0));
  if p_key is not null then select id into v_id from b360.messages where author = auth.uid() and client_key = p_key; if v_id is not null then return jsonb_build_object('id', v_id, 'repeat', true); end if; end if;
  if p_priority <> 'emergency' then perform b360.connect_charge(p_org, auth.uid()); end if;
  insert into b360.messages(org_id, building_id, unit, author, author_role, body, client_key, priority) values (p_org, p_building, p_unit, auth.uid(), v_role, p_body, p_key, p_priority) returning id into v_id;
  if p_priority = 'emergency' then insert into b360.server_audit(org_id, building_id, actor, action, detail) values (p_org, p_building, auth.uid(), 'message.emergency', jsonb_build_object('id', v_id)); end if;
  return jsonb_build_object('id', v_id);
end $$;
create or replace function b360.list_messages(p_org uuid, p_building text, p_after bigint default 0) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_roles text[]; v_units text[];
begin
  if auth.uid() is null then perform b360.fail('NOT_AUTHENTICATED', 'sign in first', '28000'); end if;
  if not b360.is_aal2() then perform b360.fail('MFA_REQUIRED', 'second authentication step required'); end if;
  v_roles := b360.my_roles(p_org, p_building);
  v_units := b360.my_units(p_org, p_building);
  if not (v_roles && b360.read_roles()) and cardinality(v_units) = 0 then perform b360.fail('FORBIDDEN', 'no role that may read messages here'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'unit', x.unit, 'author', x.author, 'authorRole', x.author_role, 'body', x.body, 'at', x.created_at, 'priority', x.priority) order by x.id)
    from (select * from b360.messages m
          where m.org_id = p_org and m.building_id = p_building and m.id > coalesce(p_after, 0)
            and m.channel_id is null -- channel messages are private to their members; management must not see them here
            and ((v_roles && b360.read_roles()) or m.unit is null or m.unit = any (v_units))
          order by m.id desc limit 500) x), '[]'::jsonb);
end $$;

-- ---------- free scheduler and HTTP client, where the platform has them ----------
do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') and exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_net with schema extensions; create extension if not exists pg_cron;
    perform cron.schedule('b360-connect-push', '* * * * *', 'select b360.connect_kick()');
    perform cron.schedule('b360-connect-clean', '17 3 * * *', 'select b360.connect_clean()');
  end if;
end $$;

revoke execute on all functions in schema b360 from public, anon;
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'b360'::regnamespace and p.proname in ('post_message','connect_people','connect_open_direct','connect_create','connect_add','connect_remove','connect_list','connect_history','connect_sync','connect_send','connect_read','connect_mute','connect_block',
    'connect_report','connect_reports_list','connect_decide','connect_search','connect_attach','connect_file_put','connect_file_get','connect_notifications','connect_notifications_read','connect_prefs_get','connect_prefs_set','connect_device_add','connect_device_remove','connect_push_key','connect_stats')
  loop execute format('grant execute on function %s to authenticated', f); end loop;
  -- The push worker only: an Edge Function inside the project. Its platform key never leaves that server. The anon role still gets nothing.
  grant usage on schema b360 to service_role;
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'b360'::regnamespace and p.proname in ('connect_vapid', 'connect_claim', 'connect_result', 'connect_ack')
  loop execute format('grant execute on function %s to service_role', f); end loop;
end $$;
