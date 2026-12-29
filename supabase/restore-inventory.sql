-- Run as an authorized operator under a writer freeze on source and restore.
-- One private JSON value per line. No titles, addresses, tokens or document bytes.
-- Compare Storage object bytes independently with scripts/compare-restore.mjs.
with inventory as (
  select 'room' as kind, r.id as key,
    encode(sha256(convert_to(jsonb_build_array(r.owner_id,r.title,r.version,
      encode(sha256(r.state),'hex'),r.password_hash,extract(epoch from r.updated_at))::text,'UTF8')),'hex') as digest
  from syncroom_v2_private.rooms r
  union all
  select 'member',room_id||'/'||user_id,role
    from syncroom_v2_private.members
  union all
  select 'update',room_id||'/'||version,
    encode(sha256(convert_to(jsonb_build_array(actor,extract(epoch from created_at),
      encode(sha256(payload),'hex'))::text,'UTF8')),'hex')
    from syncroom_v2_private.updates
  union all
  select 'version',room_id||'/'||id,
    encode(sha256(convert_to(jsonb_build_array(author_id,title,name,extract(epoch from created_at),
      encode(sha256(state),'hex'))::text,'UTF8')),'hex')
    from syncroom_v2_private.named_versions
  union all
  select 'object',name,metadata->>'size'
    from storage.objects where bucket_id='syncroom-v2-files'
  union all
  select 'bucket',id,case when not public then 'private' else 'unsafe' end
    from storage.buckets where id='syncroom-v2-files'
  union all
  select 'account',id::text,encode(sha256(convert_to(jsonb_build_array(email,
    extract(epoch from email_confirmed_at))::text,'UTF8')),'hex')
    from auth.users
)
select jsonb_build_array(kind,key,digest)::text as entry from (
  select * from inventory
  union all select 'total','rows',count(*)::text from inventory
) as checked order by kind collate "C",key collate "C";
