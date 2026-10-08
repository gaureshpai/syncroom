create table if not exists public.documents (
  id text primary key,
  title text not null default 'Quiet room notes',
  content text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.documents enable row level security;
