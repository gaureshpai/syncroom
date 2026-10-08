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

create index if not exists room_changelog_room_created_idx
  on public.room_changelog (room_id, created_at desc);

alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.yjs_documents enable row level security;
alter table public.room_changelog enable row level security;

create or replace function public.is_room_member(p_room_id text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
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

create or replace function public.create_room(
  p_room_id text,
  p_title text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  current_user_id uuid := auth.uid();
  clean_title text := trim(p_title);
begin
  if current_user_id is null then
    raise exception 'You must be signed in';
  end if;
  if p_room_id !~ '^[a-z0-9]{8}$' then
    raise exception 'Room code must be eight lowercase letters or numbers';
  end if;
  if length(clean_title) < 2 or length(clean_title) > 80 then
    raise exception 'Room title must be between 2 and 80 characters';
  end if;
  if length(p_password) < 8 or length(p_password) > 128 then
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
set search_path = public, auth
as $$
declare
  current_user_id uuid := auth.uid();
  room_record public.rooms%rowtype;
begin
  if current_user_id is null then
    raise exception 'You must be signed in';
  end if;

  select * into room_record from public.rooms where id = lower(trim(p_room_id));
  if room_record.id is null or crypt(p_password, room_record.password_hash) <> room_record.password_hash then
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
set search_path = public, auth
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
    ) order by c.created_at desc) from public.room_changelog c join auth.users u on u.id = c.user_id where c.room_id = p_room_id), '[]'::jsonb)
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
set search_path = public, auth
as $$
begin
  if not public.is_room_member(p_room_id) then
    raise exception 'You are not a member of this room';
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

