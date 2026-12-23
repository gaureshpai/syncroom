-- Run once in the Supabase SQL editor as postgres. Safe to reapply.
-- No migration or changes to legacy rooms, policies, publications or accounts.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists syncroom_v2_private;
revoke all on schema syncroom_v2_private from public, anon, authenticated, service_role;
set local search_path = syncroom_v2_private, pg_catalog;

create table if not exists rooms (
  id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (length(title) between 1 and 120),
  password_hash text,
  state bytea not null check (octet_length(state) between 1 and 8000000),
  version bigint not null default 0,
  updated_at timestamptz not null default clock_timestamp()
);
create table if not exists members (
  room_id text references rooms on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','editor','viewer','removed')),
  primary key (room_id,user_id)
);
create unique index if not exists single_owner on members(room_id) where role='owner';
create index if not exists user_rooms on members(user_id,room_id);
create table if not exists updates (
  room_id text references rooms on delete cascade,
  version bigint not null,
  actor uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  payload bytea not null,
  fingerprint bytea generated always as (sha256(payload)) stored,
  primary key(room_id,version),
  unique(room_id, fingerprint)
);
create table if not exists named_versions (
  room_id text references rooms on delete cascade,
  id uuid not null,
  name text not null check (length(name) between 1 and 80),
  author_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  title text not null,
  state bytea not null,
  primary key(room_id,id)
);
alter table named_versions enable row level security;
create table if not exists version_restores (
  room_id text, version_id uuid, actor uuid references auth.users(id) on delete cascade,
  request_id uuid, copy_id text not null references rooms on delete cascade,
  primary key(room_id,version_id,actor,request_id),
  foreign key(room_id,version_id) references named_versions(room_id,id) on delete cascade
);
alter table version_restores enable row level security;
create table if not exists activity (
  id bigint generated always as identity primary key,
  room_id text not null references rooms on delete cascade,
  actor uuid references auth.users(id) on delete set null,
  action text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists recent_activity on activity(room_id,id desc);
create table if not exists invites (
  token_hash bytea primary key,
  room_id text not null references rooms on delete cascade,
  role text not null check (role in ('editor','viewer')),
  expires_at timestamptz not null default (clock_timestamp() + interval '24 hours')
);
-- Existing tokens without a verified recipient remain unusable.
alter table invites add column if not exists recipient_email text;
-- A receipt cannot grant access again. The accepting account may only
-- retrieve its still-current membership after a lost response.
alter table invites add column if not exists accepted_by uuid;
alter table invites add column if not exists mail_claimed boolean not null default false;
-- Separate from replaceable tokens so reissuing or deleting a room cannot
-- reset the rolling per-sender limit.
create table if not exists invitation_attempts (
  sender uuid not null references auth.users(id) on delete cascade,
  attempted timestamptz not null default clock_timestamp()
);
alter table invitation_attempts add column if not exists delivery boolean not null default false;
alter table invitation_attempts enable row level security;
create index if not exists invitation_sender_time on invitation_attempts(sender,attempted);
create index if not exists room_tokens on invites(room_id);
create table if not exists presence (
  room_id text,
  user_id uuid,
  client_id text,
  cursor_data jsonb,
  seen timestamptz not null,
  primary key(room_id,user_id,client_id),
  foreign key(room_id,user_id) references members on delete cascade
);

-- Count failed joins per account and room across all application instances.
create table if not exists password_attempts (
  room_id text references rooms(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  started timestamptz not null,
  attempts integer not null,
  primary key(room_id,user_id)
);
alter table password_attempts enable row level security;
alter table rooms enable row level security;
alter table members enable row level security;
alter table updates enable row level security;
alter table activity enable row level security;
alter table invites enable row level security;
alter table presence enable row level security;
revoke all on all tables in schema syncroom_v2_private from public, anon, authenticated, service_role;
revoke all on all sequences in schema syncroom_v2_private from public, anon, authenticated, service_role;

-- Keep pgcrypto in its existing schema. Prehash the entire password so bcrypt
-- sees exactly 64 ASCII bytes even when the user enters long Unicode text.
create or replace function room_password(plain text, salt text)
returns text language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  ns name;
  result text;
begin
  select n.nspname into strict ns from pg_extension e
    join pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  execute format('select %1$I.crypt($1, coalesce($2,%1$I.gen_salt(''bf'',11)))',ns)
    into result using encode(sha256(convert_to(plain,'UTF8')),'hex'),salt;
  return result;
end $$;

create or replace view profiles as
select id, email, left(coalesce(nullif(btrim(raw_user_meta_data->>'name'),''),
  nullif(btrim(raw_user_meta_data->>'full_name'),''),split_part(email,'@',1),'Member'),80) as name
from auth.users;
revoke all on profiles from public, anon, authenticated, service_role;
revoke all on function room_password(text,text) from public, anon, authenticated, service_role;

create or replace function public.syncroom_v2(p_actor uuid, p_input jsonb)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, syncroom_v2_private, pg_temp as $$
declare
  op text := p_input->>'action';
  rid text := lower(btrim(p_input->>'roomId'));
  title_in text := btrim(p_input->>'title');
  pass text := nullif(p_input->>'password','');
  wanted text := p_input->>'role';
  client text := btrim(p_input->>'clientId');
  token text := p_input->>'token';
  actor_email text;
  accepted uuid;
  checked_hash text;
  tries integer;
  recipient text := lower(btrim(p_input->>'email'));
  key_hash bytea;
  target uuid;
  my_role text;
  -- A %ROWTYPE declaration takes a relation lock at function entry.
  -- Defer row shape resolution until after the shared cutover lock.
  doc record;
  saved record;
  saved_id uuid;
  saved_name text;
  copy_id text;
  incoming bytea;
  merged bytea;
  event_text text;
  fresh boolean;
  mapped boolean;
  peers jsonb;
  denied constant jsonb := '{"error":"Document unavailable or access revoked.","status":403}';
  invalid constant jsonb := '{"error":"Invalid request.","status":400}';
  bad_link constant jsonb := '{"error":"Invitation expired or already used.","status":403}';
begin
  -- A transaction-wide snapshot could see a stale fence after waiting for
  -- rollback. A function cannot lower its caller's transaction isolation.
  if current_setting('transaction_isolation') <> 'read committed' then
    return '{"fenced":false,"error":"Read committed isolation required.","status":503}';
  end if;
  -- An empty schema or a rollback is never a completed cutover.
  perform pg_advisory_xact_lock_shared(736427, 2);
  fresh := to_regclass('syncroom_v2_private.fresh_start') is not null;
  mapped := to_regclass('syncroom_v2_private.legacy_map') is not null;
  if op='cutover' or mapped or fresh or to_regprocedure('syncroom_v2_private.legacy_frozen()') is not null then
    if fresh = mapped
      or to_regprocedure('syncroom_v2_private.legacy_frozen()') is null then
      return '{"fenced":false,"error":"Legacy writes are not fenced.","status":503}';
    end if;
    if fresh then
      if to_regclass('public.yjs_updates') is null or not exists(select from syncroom_v2_private.fresh_start where confirmed) then
        return '{"fenced":false,"error":"Fresh start incomplete.","status":503}';
      end if;
    elsif not exists(select from syncroom_v2_private.legacy_map)
      or exists(select from syncroom_v2_private.legacy_map where baseline is null or had_updates is distinct from (to_regclass('public.yjs_updates') is not null)) then
      return '{"fenced":false,"error":"Legacy writes are not fenced.","status":503}';
    end if;
    if exists (
        select from unnest(array['rooms','room_members','room_changelog','room_invites',
          'yjs_documents','yjs_updates']) as required(rel)
        where (rel <> 'yjs_updates' or to_regclass('public.yjs_updates') is not null)
          and not exists (
            select from pg_trigger where tgrelid=to_regclass('public.'||rel)
              and tgname='syncroom_cutover' and tgenabled in ('O','A')
              and tgqual is null and tgattr=''::int2vector and tgtype=62 and tgfoid=to_regprocedure('syncroom_v2_private.legacy_frozen()')
          )
      ) then return '{"fenced":false,"error":"Legacy writes are not fenced.","status":503}'; end if;
    if op='cutover' then return '{"fenced":true}'; end if;
  end if;
  if op='health' then
    perform 1 from rooms limit 1;
    return '{"ok":true}';
  end if;
  select lower(btrim(email)) into actor_email from auth.users
    where id=p_actor and email_confirmed_at is not null;
  if nullif(actor_email,'') is null then
    return '{"error":"Sign in again.","status":401}';
  end if;
  if op='list' then
    return jsonb_build_object('rooms',coalesce((
      select jsonb_agg(jsonb_build_object('id',r.id,'title',r.title,'role',m.role,
        'updatedAt',r.updated_at) order by r.updated_at desc,r.id)
      from rooms r join members m on m.room_id=r.id
      where m.user_id=p_actor and m.role<>'removed'
    ),'[]'));
  end if;
  if op in ('create','rename') and (jsonb_typeof(p_input->'title') is distinct from 'string'
      or length(title_in) not between 1 and 120) then
    return '{"error":"Invalid title.","status":400}';
  end if;
  if op in ('create','join') and pass is not null and
    (jsonb_typeof(p_input->'password')<>'string' or length(pass) not between 4 and 256) then
    return '{"error":"Use a password with 4 to 256 characters.","status":400}';
  end if;

  if op='create' then
    rid := left(replace(gen_random_uuid()::text,'-',''),12);
    merged := decode(p_input->>'state','base64');
    if merged is null or octet_length(merged) not between 1 and 8000000 then return invalid; end if;
    insert into rooms(id,owner_id,title,password_hash,state)
      values(rid,p_actor,title_in,case when pass is not null then room_password(pass,null) end,merged)
      returning * into doc;
    insert into members values(rid,p_actor,'owner');
    insert into updates(room_id,version,actor,payload) values(rid,0,p_actor,merged);
    event_text := 'created the document';
  else
    if op='join' and token is not null then
      key_hash := sha256(convert_to(token,'UTF8'));
      select room_id into rid from invites where token_hash=key_hash;
      if not found then return bad_link; end if;
    end if;
    -- Expensive password verification must not hold the room's writer lock.
    if op='join' and token is null then
      select password_hash into checked_hash from rooms where id=rid;
      if checked_hash is null or pass is null then return denied; end if;
      insert into password_attempts as a values(rid,p_actor,clock_timestamp(),1)
        on conflict(room_id,user_id) do update set
          attempts=case when a.started <= clock_timestamp()-interval '1 minute'
            then 1 else least(6,a.attempts+1) end,
          started=case when a.started <= clock_timestamp()-interval '1 minute'
            then clock_timestamp() else a.started end
        returning attempts into tries;
      if tries>5 then return '{"error":"Try again in one minute.","status":429}'; end if;
      if room_password(pass,checked_hash)<>checked_hash then
        return '{"error":"Invalid room code or password.","status":401}';
      end if;
    end if;
    -- Serialize only this room. Every writer locks it before inspecting roles,
    -- validating an invite or comparing the current Yjs version.
    select * into doc from rooms where id=rid for update;
    if not found then return denied; end if;
  end if;

  select role into my_role from members where room_id=rid and user_id=p_actor;
  if op='join' then
    if key_hash is not null then
      select role,accepted_by into wanted,accepted from invites where token_hash=key_hash and room_id=rid
        and expires_at>clock_timestamp() and recipient_email=actor_email
        and exists(select 1 from auth.users u where u.id=p_actor
          and u.email_confirmed_at is not null and lower(btrim(u.email))=recipient_email)
        for update;
      if not found then return bad_link; end if;
      if accepted is not null then
        if accepted<>p_actor or my_role is null or my_role='removed' then return bad_link; end if;
        -- Do not restore the original grant after a downgrade.
        wanted:=my_role;
      end if;
    else
      if my_role='removed' or pass is null or doc.password_hash is null then return denied; end if;
      if checked_hash is distinct from doc.password_hash then return denied; end if;
      delete from password_attempts where room_id=rid and user_id=p_actor;
      wanted := 'editor';
    end if;
    if my_role is null or my_role='removed'
       or (key_hash is not null and my_role='viewer' and wanted='editor') then
      insert into members values(rid,p_actor,wanted)
        on conflict(room_id,user_id) do update set role=excluded.role;
      my_role := wanted;
      event_text := 'joined as ' || wanted;
    end if;
    if key_hash is not null and accepted is null then
      update invites set accepted_by=p_actor where token_hash=key_hash;
    end if;
  end if;
  if my_role is null or my_role='removed' then return denied; end if;

  -- The room lock above serializes saves, edits and role changes.
  if op in ('versions','saveVersion','previewVersion','restoreVersion') then
    if my_role not in ('owner','editor') then return denied; end if;
    if op='versions' then
      return jsonb_build_object('versions',coalesce((
        select jsonb_agg(jsonb_build_object('id',v.id,'name',v.name,'title',v.title,
          'author',coalesce(u.name,'Former member'),'createdAt',v.created_at)
          order by v.created_at desc,v.id)
        from named_versions v left join profiles u on u.id=v.author_id
        where v.room_id=rid
      ),'[]'));
    end if;
    if jsonb_typeof(p_input->'versionId') is distinct from 'string'
      or p_input->>'versionId' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      return invalid;
    end if;
    saved_id := (p_input->>'versionId')::uuid;
    select * into saved from named_versions where room_id=rid and id=saved_id;
    if op='saveVersion' then
      saved_name := regexp_replace(p_input->>'name','^[[:space:]]+|[[:space:]]+$','','g');
      if jsonb_typeof(p_input->'name') is distinct from 'string'
        or length(saved_name) not between 1 and 80 then return invalid; end if;
      if saved.id is not null then
        if saved.author_id is distinct from p_actor or saved.name<>saved_name then
          return '{"error":"Version ID already used.","status":409}';
        end if;
        return '{"ok":true}';
      end if;
      if (select count(*) from named_versions where room_id=rid)>=50 then
        return '{"error":"This document already has 50 saved versions.","status":409}';
      end if;
      insert into named_versions(room_id,id,name,author_id,title,state)
        values(rid,saved_id,saved_name,p_actor,doc.title,doc.state);
      -- Activity is included in the existing cutover rollback fingerprint.
      insert into activity(room_id,actor,action) values(rid,p_actor,'saved a version');
      return '{"ok":true}';
    end if;
    if saved.id is null then return '{"error":"Version not found.","status":404}'; end if;
    if op='previewVersion' then
      return jsonb_build_object('state',replace(encode(saved.state,'base64'),chr(10),''));
    end if;
    if jsonb_typeof(p_input->'requestId') is distinct from 'string'
      or p_input->>'requestId' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      return invalid;
    end if;
    select vr.copy_id into copy_id from version_restores vr where vr.room_id=rid and
      vr.version_id=saved_id and vr.actor=p_actor and vr.request_id=(p_input->>'requestId')::uuid;
    if found then return jsonb_build_object('roomId',copy_id); end if;
    copy_id := left(replace(gen_random_uuid()::text,'-',''),12);
    insert into rooms(id,owner_id,title,state)
      values(copy_id,p_actor,left('Copy of '||saved.title,120),saved.state);
    insert into members(room_id,user_id,role) values(copy_id,p_actor,'owner');
    insert into updates(room_id,version,actor,payload) values(copy_id,0,p_actor,saved.state);
    insert into version_restores(room_id,version_id,actor,request_id,copy_id)
      values(rid,saved_id,p_actor,(p_input->>'requestId')::uuid,copy_id);
    insert into activity(room_id,actor,action) values(copy_id,p_actor,'restored a saved version');
    return jsonb_build_object('roomId',copy_id);
  end if;

  if op='sync' then
    if my_role='viewer' and p_input->>'writing'='true' then return denied; end if;
    if jsonb_typeof(p_input->'clientId') is distinct from 'string'
       or length(client) not between 1 and 120 or length((p_input->'cursor')::text)>4096 then
      return invalid;
    end if;
    delete from presence where room_id=rid and seen<clock_timestamp()-interval '12 seconds';
    insert into presence values(rid,p_actor,client,p_input->'cursor',clock_timestamp())
      on conflict(room_id,user_id,client_id) do update set
        cursor_data=excluded.cursor_data,seen=excluded.seen;
    select coalesce(jsonb_agg(jsonb_build_object('id',p.user_id,'name',u.name,
      'clientId',p.client_id,'cursor',p.cursor_data)),'[]') into peers
      from presence p join profiles u on u.id=p.user_id
      where p.room_id=rid and (p.user_id<>p_actor or p.client_id<>client);
    return jsonb_build_object('role',my_role,'peers',peers,'version',doc.version,
      'state',replace(encode(doc.state,'base64'),chr(10),''));
  elsif op='commit' then
    -- Do not expose a conflict hint to an editor whose access has since changed.
    if my_role not in ('editor','owner') then return denied; end if;
    if p_input->>'version' is distinct from doc.version::text then
      return '{"error":"Refresh the snapshot and merge again.","status":409}';
    end if;
    incoming := decode(p_input->>'update','base64');
    merged := decode(p_input->>'state','base64');
    if incoming is null or merged is null or octet_length(incoming)=0 or octet_length(merged)=0 then
      return invalid;
    end if;
    if octet_length(merged)>8000000 or octet_length(incoming)>9000000 then
      return '{"error":"Document too large.","status":413}';
    end if;
    if merged=doc.state or exists(select 1 from updates where room_id=rid and fingerprint=sha256(incoming)) then
      return jsonb_build_object('version',doc.version,'duplicate',true);
    end if;
    insert into updates(room_id,version,actor,payload) values(rid,doc.version+1,p_actor,incoming);
    update rooms set state=merged,version=doc.version+1,updated_at=clock_timestamp() where id=rid;
    if not exists(select 1 from activity where room_id=rid and actor=p_actor
      and action='edited the document' and created_at>clock_timestamp()-interval '1 minute') then
      insert into activity(room_id,actor,action) values(rid,p_actor,'edited the document');
    end if;
    return jsonb_build_object('version',doc.version+1);
  elsif op='leave' then
    if my_role='owner' then return '{"error":"The owner cannot leave.","status":400}'; end if;
    update members set role='removed' where room_id=rid and user_id=p_actor;
    delete from presence where room_id=rid and user_id=p_actor;
    delete from invites where room_id=rid and recipient_email=actor_email;
    insert into activity(room_id,actor,action) values(rid,p_actor,'left the document');
    return '{}';
  elsif op in ('rename','access','invite','claimMail','delete') then
    if my_role<>'owner' then return denied; end if;
    -- Enforce separate rolling budgets at issuance AND delivery, including
    -- links created in a previous window. Only a valid claim spends a slot.
    if op in ('claimMail','invite') then
      perform pg_advisory_xact_lock(hashtext('syncroom-v2-invite:'||p_actor::text));
      delete from invitation_attempts where sender=p_actor and attempted<=clock_timestamp()-interval '1 hour';
      if (select count(*) from invitation_attempts where sender=p_actor and delivery=(op='claimMail') and attempted>clock_timestamp()-interval '1 minute')>=20
         or (select count(*) from invitation_attempts where sender=p_actor and delivery=(op='claimMail'))>=100 then
        return '{"error":"Too many invitations. Try again later.","status":429}';
      end if;
    end if;
    if op='delete' then
      delete from rooms where id=rid;
      return '{}';
    elsif op='rename' then
      update rooms set title=title_in,updated_at=clock_timestamp() where id=rid returning * into doc;
      event_text := 'renamed the document';
    elsif op='claimMail' then
      -- Exactly one delivery attempt for a still-current, unspent link.
      update invites set mail_claimed=true
      where token_hash=sha256(convert_to(token,'UTF8')) and room_id=rid
        and accepted_by is null and not mail_claimed and expires_at>clock_timestamp()
        and recipient_email is not null
      returning recipient_email into recipient;
      if not found then return bad_link; end if;
      insert into invitation_attempts(sender,delivery) values(p_actor,true);
      return jsonb_build_object('email',recipient);
    elsif op='invite' then
      if wanted is null or wanted not in ('editor','viewer') then return invalid; end if;
      if jsonb_typeof(p_input->'email') is distinct from 'string'
         or recipient=actor_email or length(recipient)>254
         or recipient !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
        return '{"error":"Enter another person''s email address.","status":400}';
      end if;
      insert into invitation_attempts(sender) values(p_actor);
      token := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
      delete from invites where room_id=rid and (expires_at<=clock_timestamp() or recipient_email=recipient);
      insert into invites(token_hash,room_id,role,recipient_email)
        values(sha256(convert_to(token,'UTF8')),rid,wanted,recipient);
      insert into activity(room_id,actor,action) values(rid,p_actor,'created a '||wanted||' invitation');
      return jsonb_build_object('token',token);
    else
      if wanted is null or wanted not in ('editor','viewer','remove') then return invalid; end if;
      target := (p_input->>'userId')::uuid;
      update members set role=case when wanted='remove' then 'removed' else wanted end
        where room_id=rid and user_id=target and role in ('editor','viewer');
      if not found then return '{"error":"Member unavailable.","status":400}'; end if;
      delete from invites where room_id=rid and recipient_email=(
        select lower(btrim(email)) from auth.users where id=target);
      delete from presence where room_id=rid and user_id=target;
      event_text := case when wanted='remove' then 'removed a member'
        else 'changed a member''s role to '||wanted end;
    end if;
  elsif op is null or op not in ('room','create','join') then return invalid;
  end if;
  if event_text is not null then
    insert into activity(room_id,actor,action) values(rid,p_actor,event_text);
  end if;
  return jsonb_build_object('room',jsonb_build_object(
    'id',rid,'title',doc.title,'updatedAt',doc.updated_at,'role',my_role,
    'members',(select jsonb_agg(jsonb_build_object('id',u.id,'name',u.name,'email',u.email,
       'role',m.role) order by (m.role='owner') desc,u.name)
      from members m join profiles u on u.id=m.user_id
      where m.room_id=rid and m.role<>'removed'),
    'changelog',coalesce((select jsonb_agg(jsonb_build_object('id',a.id::text,'action',a.action,
      'name',coalesce(u.name,'Former member'),'created_at',a.created_at) order by a.id desc)
      from (select * from activity where room_id=rid order by id desc limit 50) a
      left join profiles u on u.id=a.actor),'[]')
  ));
exception when invalid_text_representation or invalid_parameter_value then
  return invalid;
end $$;

revoke all on function public.syncroom_v2(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.syncroom_v2(uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
