create table if not exists public.documents (
  id text primary key,
  title text not null default 'Quiet room notes',
  content text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.documents enable row level security;

create table if not exists public.yjs_documents (
  room text primary key,
  state text not null,
  updated_at timestamptz not null default now()
);

alter table public.yjs_documents enable row level security;

-- This learning sandbox allows the public demo room to use the anon key.
-- Add authenticated membership policies before using private rooms in production.
drop policy if exists "learning room state is readable" on public.yjs_documents;
drop policy if exists "learning room state is writable" on public.yjs_documents;
drop policy if exists "learning room state can be updated" on public.yjs_documents;
create policy "learning room state is readable"
  on public.yjs_documents for select
  to anon, authenticated
  using (true);

create policy "learning room state is writable"
  on public.yjs_documents for insert
  to anon, authenticated
  with check (true);

create policy "learning room state can be updated"
  on public.yjs_documents for update
  to anon, authenticated
  using (true)
  with check (true);
