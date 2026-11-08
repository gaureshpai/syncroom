-- Apply manually to an existing deployment after reviewing. No production changes were applied.
create or replace function public.create_room(
  p_room_id text,
  p_title text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  current_user_id uuid := auth.uid();
  clean_title text := trim(p_title);
begin
  if current_user_id is null then
    raise exception 'You must be signed in';
  end if;
  if p_room_id is null or p_room_id !~ '^[a-z0-9]{8}$' then
    raise exception 'Room code must be eight lowercase letters or numbers';
  end if;
  if clean_title is null or length(clean_title) < 2 or length(clean_title) > 80 then
    raise exception 'Room title must be between 2 and 80 characters';
  end if;
  if p_password is null or octet_length(p_password) > 72 or length(p_password) < 8 or length(p_password) > 128 then
    raise exception 'Room password must be at least 8 characters';
  end if;

  insert into public.rooms (id, title, password_hash, created_by)
  values (p_room_id, clean_title, crypt(p_password, gen_salt('bf')), current_user_id);

  insert into public.room_members (room_id, user_id, role)
  values (p_room_id, current_user_id, 'owner');

  insert into public.room_changelog (room_id, user_id, action, details)
  values (p_room_id, current_user_id, 'room_created', jsonb_build_object('title', clean_title));

  return jsonb_build_object('id', p_room_id, 'title', clean_title, 'role', 'owner');
end;
$$;

create or replace function public.join_room(
  p_room_id text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  current_user_id uuid := auth.uid();
  room_record public.rooms%rowtype;
begin
  if current_user_id is null then
    raise exception 'You must be signed in';
  end if;

  select * into room_record from public.rooms where id = lower(trim(p_room_id));
  if p_password is null or octet_length(p_password) > 72 or room_record.id is null
    or crypt(p_password, room_record.password_hash) is distinct from room_record.password_hash then
    raise exception 'Room code or password is incorrect';
  end if;

  insert into public.room_members (room_id, user_id, role)
  values (room_record.id, current_user_id, 'member')
  on conflict (room_id, user_id) do nothing;

  insert into public.room_changelog (room_id, user_id, action)
  values (room_record.id, current_user_id, 'member_joined');

  return jsonb_build_object('id', room_record.id, 'title', room_record.title, 'role', 'member');
end;
$$;

create or replace function public.get_room_snapshot(p_room_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  room_record public.rooms%rowtype;
begin
  if not public.is_room_member(p_room_id) then
    raise exception 'You are not a member of this room';
  end if;
  select * into room_record from public.rooms where id = p_room_id;
  return jsonb_build_object(
    'id', room_record.id,
    'title', room_record.title,
    'role', (select role from public.room_members where room_id = p_room_id and user_id = auth.uid()),
    'members', coalesce((select jsonb_agg(jsonb_build_object(
      'id', rm.user_id,
      'email', coalesce(u.email, 'Member'),
      'role', rm.role,
      'joined_at', rm.joined_at
    ) order by rm.joined_at) from public.room_members rm join auth.users u on u.id = rm.user_id where rm.room_id = p_room_id), '[]'::jsonb),
    'changelog', coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'action', c.action,
      'email', coalesce(u.email, 'Member'),
      'details', c.details,
      'created_at', c.created_at
    ) order by c.created_at desc) from (
      select * from public.room_changelog where room_id = p_room_id
      order by created_at desc, id desc limit 100
    ) c join auth.users u on u.id = c.user_id), '[]'::jsonb)
  );
end;
$$;

create or replace function public.record_room_event(
  p_room_id text,
  p_action text,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
begin
  if not public.is_room_member(p_room_id) then
    raise exception 'You are not a member of this room';
  end if;
  if p_action is null or p_action not in ('document_edited', 'room_renamed') then
    raise exception 'Unsupported room event';
  end if;
  if jsonb_typeof(p_details) is distinct from 'object' or octet_length(p_details::text) > 4096 then
    raise exception 'Room event details must be a small object';
  end if;
  if p_action = 'room_renamed' then
    if p_details->>'title' is null or length(trim(p_details->>'title')) not between 2 and 80 then
      raise exception 'Room title must be between 2 and 80 characters';
    end if;
    update public.rooms set title = trim(p_details->>'title') where id = p_room_id;
  end if;
  insert into public.room_changelog (room_id, user_id, action, details)
  values (p_room_id, auth.uid(), p_action, coalesce(p_details, '{}'::jsonb));
end;
$$;

create or replace function public.create_room_invite(
  p_room_id text,
  p_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  raw_token text := encode(gen_random_bytes(24), 'hex');
  invite_email text := lower(trim(p_email));
begin
  if not public.is_room_member(p_room_id) then
    raise exception 'You are not a member of this room';
  end if;
  if invite_email is null or length(invite_email) > 254 or invite_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'Enter a valid email address';
  end if;
  insert into public.room_invites (room_id, email, token_hash, invited_by)
  values (p_room_id, invite_email, encode(digest(raw_token, 'sha256'), 'hex'), auth.uid());
  insert into public.room_changelog (room_id, user_id, action, details)
  values (p_room_id, auth.uid(), 'invite_sent', jsonb_build_object('email', invite_email));
  return jsonb_build_object('room_id', p_room_id, 'email', invite_email, 'token', raw_token);
end;
$$;

create or replace function public.accept_room_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  current_user_id uuid := auth.uid();
  current_email text;
  invite_record public.room_invites%rowtype;
  room_record public.rooms%rowtype;
begin
  if current_user_id is null then raise exception 'You must be signed in'; end if;
  select email into current_email from auth.users where id = current_user_id;
  select * into invite_record from public.room_invites
    where token_hash = encode(digest(p_token, 'sha256'), 'hex')
      and accepted_at is null and expires_at > now()
    for update;
  if p_token is null or current_email is null or invite_record.id is null
    or lower(current_email) is distinct from invite_record.email then
    raise exception 'This invite is invalid, expired, or belongs to another email';
  end if;
  insert into public.room_members (room_id, user_id, role)
  values (invite_record.room_id, current_user_id, 'member')
  on conflict (room_id, user_id) do nothing;
  update public.room_invites set accepted_at = now() where id = invite_record.id;
  insert into public.room_changelog (room_id, user_id, action)
  values (invite_record.room_id, current_user_id, 'member_joined');
  select * into room_record from public.rooms where id = invite_record.room_id;
  return jsonb_build_object('id', room_record.id, 'title', room_record.title, 'role', 'member');
end;
$$;

revoke select on public.rooms from anon, authenticated;
grant select (id, title, created_by, created_at) on public.rooms to authenticated;
notify pgrst, 'reload schema';
