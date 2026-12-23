-- One-time alternative to conversion for the six-table legacy append layout.
-- Stop ALL shared writers first. This freezes legacy development too.
begin isolation level read committed;
set local lock_timeout = '5s';
set local search_path = pg_catalog, syncroom_v2_private, pg_temp;
do $$
declare
  rel text;
  populated boolean;
begin
  perform pg_advisory_xact_lock(736427, 2);
  if to_regclass('syncroom_v2_private.legacy_map') is not null
    or to_regclass('syncroom_v2_private.fresh_start') is not null then
    raise exception 'Cutover already initialized';
  end if;
  lock table public.rooms, public.room_members, public.yjs_documents,
    public.room_changelog, public.room_invites, public.yjs_updates in access exclusive mode;
  foreach rel in array array['rooms','members','updates','invites','activity',
    'named_versions','version_restores','presence','password_attempts','invitation_attempts']
  loop
    execute format('lock table syncroom_v2_private.%I in access exclusive mode', rel);
    execute format('select exists(select from syncroom_v2_private.%I)', rel) into populated;
    if populated then raise exception 'Target already populated'; end if;
  end loop;
end $$;

create table syncroom_v2_private.fresh_start (confirmed boolean primary key check (confirmed));
alter table syncroom_v2_private.fresh_start enable row level security;
revoke all on syncroom_v2_private.fresh_start from public, anon, authenticated, service_role;
insert into syncroom_v2_private.fresh_start values (true);

create function syncroom_v2_private.legacy_frozen() returns trigger language plpgsql as $$
begin raise exception 'Legacy writes frozen. Keep the tab open and export unsaved edits.'; end $$;
revoke all on function syncroom_v2_private.legacy_frozen() from public, anon, authenticated, service_role;
do $$
declare rel text;
begin
  foreach rel in array array['rooms','room_members','yjs_documents','room_changelog','room_invites','yjs_updates']
  loop
    execute format('create trigger syncroom_cutover before insert or update or delete or truncate
      on public.%I for each statement execute function syncroom_v2_private.legacy_frozen()', rel);
  end loop;
  if public.syncroom_v2(null, '{"action":"cutover"}') -> 'fenced' is distinct from 'true'::jsonb then
    raise exception 'Fresh start fence verification failed';
  end if;
end $$;
commit;
