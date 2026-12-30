-- Optional addition to standalone-v2.sql. Run once in the Supabase SQL editor as
-- postgres, after the hosted editor is installed. Safe to reapply.
-- The app works with or without it: until this exists it keeps using syncroom_v2.
begin;
set local lock_timeout = '5s';
set local search_path = syncroom_v2_private, pg_catalog;

-- A private Realtime topic per room. It is random and changes when someone is
-- removed, so a listener who joined earlier is left on a topic nobody uses.
alter table rooms add column if not exists live_topic uuid not null default gen_random_uuid();

-- Announcements say that something changed, never what. Tabs then ask the app
-- server, which checks access again. A failed announcement never fails a save.
create or replace function announce(topic uuid, event text, payload jsonb)
returns void language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  perform realtime.send(payload,event,'syncroom-v2:'||topic::text,true);
exception when others then null;
end $$;

create or replace function room_saved() returns trigger language plpgsql security definer
set search_path = pg_catalog, syncroom_v2_private, pg_temp as $$
begin
  perform announce(new.live_topic,'saved',jsonb_build_object('version',new.version));
  return null;
end $$;
create or replace trigger room_saved after update of version on rooms
  for each row when (new.version is distinct from old.version) execute function room_saved();

create or replace function access_changed() returns trigger language plpgsql security definer
set search_path = pg_catalog, syncroom_v2_private, pg_temp as $$
declare
  topic uuid;
begin
  select live_topic into topic from rooms where id=old.room_id;
  -- A deleted room has already taken its topic with it.
  if not found then return null; end if;
  perform announce(topic,'access','{}');
  if tg_op='DELETE' or new.role='removed' then
    update rooms set live_topic=gen_random_uuid() where id=old.room_id;
  end if;
  return null;
end $$;
create or replace trigger access_changed after update of role on members
  for each row when (new.role is distinct from old.role) execute function access_changed();
create or replace trigger member_deleted after delete on members
  for each row execute function access_changed();
revoke all on function announce(uuid,text,jsonb), room_saved(), access_changed()
  from public, anon, authenticated, service_role;

-- The app server signs a token for one topic and names no user in it.
do $$ begin
  if to_regclass('realtime.messages') is null then return; end if;
  drop policy if exists "syncroom v2 listeners" on realtime.messages;
  create policy "syncroom v2 listeners" on realtime.messages for select to authenticated
    using (extension='broadcast' and (select realtime.topic()) like 'syncroom-v2:%'
      and (select realtime.topic()) =
        (select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'syncroom_topic'));
end $$;

-- Read a room for one poll. The state is left out when the caller already
-- holds this version, so an idle tab never transfers the document.
create or replace function public.syncroom_v2_poll(p_actor uuid, p_input jsonb)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, syncroom_v2_private, pg_temp as $$
declare
  rid text := lower(btrim(p_input->>'roomId'));
  client text := btrim(p_input->>'clientId');
  writing boolean := coalesce(p_input->>'writing'='true',false);
  fence jsonb;
  doc record;
  my_role text;
  was record;
  peers jsonb;
  reply jsonb;
  denied constant jsonb := '{"error":"Document unavailable or access revoked.","status":403}';
begin
  -- Reuse the cutover lock, isolation and fence checks of the main function.
  fence := public.syncroom_v2(null,'{"action":"cutover"}');
  if fence->'fenced' is distinct from 'true'::jsonb then return fence; end if;
  if not exists(select 1 from auth.users where id=p_actor
      and email_confirmed_at is not null and nullif(btrim(email),'') is not null) then
    return '{"error":"Sign in again.","status":401}';
  end if;
  -- Polls can run together. SHARE still conflicts with membership changes
  -- (FOR UPDATE on the room) and document writes. Commits recheck access.
  select * into doc from rooms where id=rid for share;
  if not found then return denied; end if;
  select role into my_role from members where room_id=rid and user_id=p_actor;
  if my_role is null or my_role='removed' or (writing and my_role='viewer') then return denied; end if;
  if jsonb_typeof(p_input->'clientId') is distinct from 'string'
     or length(client) not between 1 and 120 or length((p_input->'cursor')::text)>4096 then
    return '{"error":"Invalid request.","status":400}';
  end if;
  delete from presence where room_id=rid and seen<clock_timestamp()-interval '12 seconds';
  select cursor_data into was from presence
    where room_id=rid and user_id=p_actor and client_id=client;
  -- A save announces itself, so only a quiet arrival or cursor move needs this.
  if not writing and (not found or was.cursor_data is distinct from p_input->'cursor') then
    perform announce(doc.live_topic,'presence',jsonb_build_object('clientId',client));
  end if;
  insert into presence values(rid,p_actor,client,p_input->'cursor',clock_timestamp())
    on conflict(room_id,user_id,client_id) do update set
      cursor_data=excluded.cursor_data,seen=excluded.seen;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.user_id,'name',u.name,
    'clientId',p.client_id,'cursor',p.cursor_data)),'[]') into peers
    from presence p join profiles u on u.id=p.user_id
    where p.room_id=rid and (p.user_id<>p_actor or p.client_id<>client);
  reply := jsonb_build_object('role',my_role,'peers',peers,'version',doc.version);
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    reply := reply || jsonb_build_object('topic','syncroom-v2:'||doc.live_topic::text);
  end if;
  if writing or p_input->>'known' is distinct from doc.version::text then
    reply := reply || jsonb_build_object('state',replace(encode(doc.state,'base64'),chr(10),''));
  end if;
  return reply;
end $$;

revoke all on function public.syncroom_v2_poll(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.syncroom_v2_poll(uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
