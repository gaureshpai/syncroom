-- Syncroom database setup and upgrade (through migration 008).
-- Run this ENTIRE file in Supabase SQL Editor after backup/staging verification.
-- Supports a fresh project and the repository's original/001-008 schemas.
-- Preserves existing rows; custom schema drift requires separate review.
-- Close old editor tabs before upgrading. Auth, email and Vercel settings are separate.
begin;
set local lock_timeout = '10s';

create extension if not exists pgcrypto;

create table if not exists public.rooms (
  id text primary key,
  title text not null,
  password_hash text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.room_members (
  room_id text not null references public.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table if not exists public.yjs_documents (
  room text primary key references public.rooms(id) on delete cascade,
  state text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.room_changelog (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.room_invites (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  email text not null,
  token_hash text not null unique,
  invited_by uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- CREATE TABLE IF NOT EXISTS does not add columns to an existing table.
-- Keep historical accepted invitations unbound rather than guessing an actor.
alter table public.room_invites add column if not exists accepted_by uuid
  references auth.users(id) on delete set null;

create index if not exists room_invites_sender_created_idx
  on public.room_invites (invited_by, created_at desc);

create index if not exists room_changelog_room_created_idx
  on public.room_changelog (room_id, created_at desc);

alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.yjs_documents enable row level security;
alter table public.room_changelog enable row level security;
alter table public.room_invites enable row level security;

create or replace function public.is_room_member(p_room_id text)
returns boolean
language sql
stable
security definer
set search_path = public, auth, extensions
as $$
  select exists (
    select 1
    from public.room_members
    where room_id = p_room_id and user_id = auth.uid()
  );
$$;

revoke all on function public.is_room_member(text) from public;
grant execute on function public.is_room_member(text) to authenticated;

drop policy if exists "members can read their rooms" on public.rooms;
create policy "members can read their rooms"
  on public.rooms for select
  to authenticated
  using (public.is_room_member(id));

drop policy if exists "members can read room membership" on public.room_members;
create policy "members can read room membership"
  on public.room_members for select
  to authenticated
  using (public.is_room_member(room_id));

drop policy if exists "members can read document state" on public.yjs_documents;
create policy "members can read document state"
  on public.yjs_documents for select
  to authenticated
  using (public.is_room_member(room));

drop policy if exists "members can write document state" on public.yjs_documents;
create policy "members can write document state"
  on public.yjs_documents for insert
  to authenticated
  with check (public.is_room_member(room));

drop policy if exists "members can update document state" on public.yjs_documents;
create policy "members can update document state"
  on public.yjs_documents for update
  to authenticated
  using (public.is_room_member(room))
  with check (public.is_room_member(room));

drop policy if exists "members can read room changelog" on public.room_changelog;
create policy "members can read room changelog"
  on public.room_changelog for select
  to authenticated
  using (public.is_room_member(room_id));

drop policy if exists "members can read their invites" on public.room_invites;
create policy "members can read their invites"
  on public.room_invites for select
  to authenticated
  using (public.is_room_member(room_id));

drop function if exists public.create_room(text, text, text);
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

revoke all on function public.create_room(text, text, text) from public;
revoke all on function public.join_room(text, text) from public;
revoke all on function public.get_room_snapshot(text) from public;
revoke all on function public.record_room_event(text, text, jsonb) from public;
grant execute on function public.create_room(text, text, text) to authenticated;
grant execute on function public.join_room(text, text) to authenticated;
grant execute on function public.get_room_snapshot(text) to authenticated;
grant execute on function public.record_room_event(text, text, jsonb) to authenticated;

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
  invite_id uuid := gen_random_uuid();
begin
  if not public.is_room_member(p_room_id) then
    raise exception 'You are not a member of this room';
  end if;
  if invite_email is null or length(invite_email) > 254 or invite_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'Enter a valid email address';
  end if;
  perform pg_advisory_xact_lock(hashtext('syncroom-invite:' || auth.uid()::text));
  if (select count(*) from public.room_invites where invited_by = auth.uid()
      and created_at > now() - interval '1 minute') >= 20
    or (select count(*) from public.room_invites where invited_by = auth.uid()
      and created_at > now() - interval '1 hour') >= 100 then
    raise exception 'Too many invitations' using errcode = 'P4290';
  end if;
  insert into public.room_invites (id, room_id, email, token_hash, invited_by)
  values (invite_id, p_room_id, invite_email, encode(digest(raw_token, 'sha256'), 'hex'), auth.uid());
  return jsonb_build_object('id', invite_id, 'room_id', p_room_id, 'email', invite_email, 'token', raw_token);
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
  member_role text;
begin
  if current_user_id is null then raise exception 'You must be signed in'; end if;
  select email into current_email from auth.users where id = current_user_id;
  select * into invite_record from public.room_invites
    where token_hash = encode(digest(p_token, 'sha256'), 'hex')
      and expires_at > now()
    for update;
  if p_token is null or current_email is null or invite_record.id is null
    or lower(current_email) is distinct from invite_record.email then
    raise exception 'This invite is invalid, expired, or belongs to another email';
  end if;
  if invite_record.accepted_at is not null then
    -- Only the original authenticated recipient can recover an ambiguous
    -- response. Never recreate revoked membership or infer a historical actor.
    if invite_record.accepted_by is distinct from current_user_id
      or not exists (select 1 from public.room_members
        where room_id = invite_record.room_id and user_id = current_user_id) then
      raise exception 'This invite is invalid, expired, or belongs to another email';
    end if;
  else
    insert into public.room_members (room_id, user_id, role)
    values (invite_record.room_id, current_user_id, 'member')
    on conflict (room_id, user_id) do nothing;
    update public.room_invites set accepted_at = now(), accepted_by = current_user_id
      where id = invite_record.id;
    insert into public.room_changelog (room_id, user_id, action)
    values (invite_record.room_id, current_user_id, 'member_joined');
  end if;
  select * into room_record from public.rooms where id = invite_record.room_id;
  select role into member_role from public.room_members
    where room_id = invite_record.room_id and user_id = current_user_id;
  return jsonb_build_object('id', room_record.id, 'title', room_record.title, 'role', member_role);
end;
$$;

revoke all on function public.create_room_invite(text, text) from public;
revoke all on function public.accept_room_invite(text) from public, anon;
grant execute on function public.create_room_invite(text, text) to authenticated;
grant execute on function public.accept_room_invite(text) to authenticated;

-- RLS controls rows, not columns. Members must not retrieve password hashes.
revoke select on public.rooms from anon, authenticated;
grant select (id, title, created_by, created_at) on public.rooms to authenticated;

-- Private Realtime channels use room:<id>; authorize both send and receive.
drop policy if exists "room members receive broadcasts" on realtime.messages;
create policy "room members receive broadcasts"
  on realtime.messages for select to authenticated
  using (extension = 'broadcast' and realtime.topic() ~ '^room:[a-z0-9]{8}$'
    and public.is_room_member(substring(realtime.topic() from 6)));
drop policy if exists "room members send broadcasts" on realtime.messages;
create policy "room members send broadcasts"
  on realtime.messages for insert to authenticated
  with check (extension = 'broadcast' and realtime.topic() ~ '^room:[a-z0-9]{8}$'
    and public.is_room_member(substring(realtime.topic() from 6)));

-- Immutable deltas preserve concurrent CRDT histories; snapshots are legacy seeds.
create table if not exists public.yjs_updates (
  sequence bigint generated always as identity unique,
  id uuid primary key,
  room text not null references public.rooms(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  state text not null check (octet_length(state) between 1 and 2097152),
  created_at timestamptz not null default now()
);
create index if not exists yjs_updates_room_sequence_idx on public.yjs_updates(room, sequence);
alter table public.yjs_updates enable row level security;
grant select on public.yjs_updates to authenticated;
drop policy if exists "members read room updates" on public.yjs_updates;
create policy "members read room updates" on public.yjs_updates for select to authenticated
  using (public.is_room_member(room));

-- Existing state remains readable, but old clients must not overwrite its seed.
drop policy if exists "members can write document state" on public.yjs_documents;
drop policy if exists "members can update document state" on public.yjs_documents;

alter table public.yjs_updates alter column user_id drop not null;
alter table public.yjs_updates drop constraint if exists yjs_updates_user_id_fkey;
alter table public.yjs_updates add constraint yjs_updates_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete set null;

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

-- Read-only trusted readiness probe: never reserve or append a document delta.
create or replace function public.check_room_append(p_room text, p_user_id uuid)
returns boolean language plpgsql stable security definer
set search_path = public, auth, extensions
as $$
declare
  append_function regprocedure;
begin
  if not exists (
    select 1 from public.room_members m join auth.users u on u.id = m.user_id
    where m.room_id = p_room and m.user_id = p_user_id
  ) then raise exception 'You are not a member of this room' using errcode = '42501'; end if;
  append_function := to_regprocedure('public.append_room_update(uuid,text,text,uuid)');
  if append_function is null then return false; end if;
  return has_function_privilege('service_role', append_function, 'EXECUTE');
end;
$$;
revoke all on function public.check_room_append(text, uuid) from public, anon, authenticated;
grant execute on function public.check_room_append(text, uuid) to service_role;

notify pgrst, 'reload schema';

commit;

-- Database setup only: this is not hosted API/Auth/Realtime verification.
select 'Syncroom database schema applied through 008' as result;
