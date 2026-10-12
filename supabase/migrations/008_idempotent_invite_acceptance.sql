-- Preserve accepted rows without guessing which historical account accepted them.
alter table public.room_invites add column if not exists accepted_by uuid
  references auth.users(id) on delete set null;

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

revoke all on function public.accept_room_invite(text) from public, anon;
grant execute on function public.accept_room_invite(text) to authenticated;
notify pgrst, 'reload schema';
