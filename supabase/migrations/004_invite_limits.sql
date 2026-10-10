create index if not exists room_invites_sender_created_idx on public.room_invites (invited_by, created_at desc);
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
notify pgrst, 'reload schema';
