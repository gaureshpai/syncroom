alter table public.yjs_updates alter column user_id drop not null;
alter table public.yjs_updates drop constraint if exists yjs_updates_user_id_fkey;
alter table public.yjs_updates add constraint yjs_updates_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete set null;
