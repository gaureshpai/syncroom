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
