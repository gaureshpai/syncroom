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
grant select, insert on public.yjs_updates to authenticated;
grant usage on sequence public.yjs_updates_sequence_seq to authenticated;
drop policy if exists "members read room updates" on public.yjs_updates;
create policy "members read room updates" on public.yjs_updates for select to authenticated
  using (public.is_room_member(room));
drop policy if exists "members append room updates" on public.yjs_updates;
create policy "members append room updates" on public.yjs_updates for insert to authenticated
  with check (public.is_room_member(room) and user_id = auth.uid());
-- Existing state remains readable, but old clients must not overwrite its seed.
drop policy if exists "members can write document state" on public.yjs_documents;
drop policy if exists "members can update document state" on public.yjs_documents;

-- Serialize same-room inserts before assigning sequence IDs. This makes cursor
-- pagination safe even when transactions would otherwise commit out of order.
revoke insert on public.yjs_updates from authenticated;
create or replace function public.append_room_update(p_id uuid, p_room text, p_state text)
returns void language plpgsql security definer
set search_path = public, auth, extensions
as $$
begin
  if not public.is_room_member(p_room) then raise exception 'You are not a member of this room'; end if;
  if p_id is null or p_state is null then raise exception 'Update id and state are required'; end if;
  perform pg_advisory_xact_lock(hashtext('syncroom-update:' || p_room));
  insert into public.yjs_updates (id, room, user_id, state)
    values (p_id, p_room, auth.uid(), p_state)
    on conflict (id) do nothing;
end;
$$;
revoke all on function public.append_room_update(uuid, text, text) from public;
grant execute on function public.append_room_update(uuid, text, text) to authenticated;
