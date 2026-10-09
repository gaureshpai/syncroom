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
