-- Only the trusted server validates Yjs wire data and supplies the verified user.
-- Browser keys cannot append directly, even when the caller is a room member.
drop function if exists public.append_room_update(uuid, text, text);
revoke insert on public.yjs_updates from public, anon, authenticated;
revoke usage on sequence public.yjs_updates_sequence_seq from public, anon, authenticated;
drop policy if exists "members append room updates" on public.yjs_updates;

create or replace function public.append_room_update(
  p_id uuid, p_room text, p_state text, p_user_id uuid
) returns void language plpgsql security definer
set search_path = public, auth, extensions
as $$
declare
  existing public.yjs_updates%rowtype;
begin
  if p_id is null or p_user_id is null or p_room is null or p_state is null then
    raise exception 'Update id, room, state and verified user are required';
  end if;
  if not exists (
    select 1 from public.room_members m join auth.users u on u.id = m.user_id
    where m.room_id = p_room and m.user_id = p_user_id
  ) then raise exception 'You are not a member of this room' using errcode = '42501'; end if;
  if octet_length(p_state) not between 1 and 2097152
     or p_state !~ '^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$'
     or replace(encode(decode(p_state, 'base64'), 'base64'), E'\n', '') <> p_state then
    raise exception 'Update must be bounded canonical base64';
  end if;
  -- The server additionally decodes and validates the Yjs update before this RPC.
  perform pg_advisory_xact_lock(hashtext('syncroom-update:' || p_room));
  insert into public.yjs_updates (id, room, user_id, state)
    values (p_id, p_room, p_user_id, p_state)
    on conflict (id) do nothing;
  select * into existing from public.yjs_updates where id = p_id;
  if existing.room is distinct from p_room
     or existing.user_id is distinct from p_user_id
     or existing.state is distinct from p_state then
    raise exception 'Update id already belongs to different data' using errcode = 'PT409';
  end if;
end;
$$;
revoke all on function public.append_room_update(uuid, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.append_room_update(uuid, text, text, uuid) to service_role;
