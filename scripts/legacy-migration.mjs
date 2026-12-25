// Pure plan generator for owner-run SQL. No connection, credentials or CLI.
import { createHash } from "node:crypto";
import { convertLegacy, legacyTitle } from "./legacy-content.mjs";

const tables = [
  "rooms",
  "room_members",
  "yjs_documents",
  "room_changelog",
  "room_invites",
];
const v2 = ["rooms", "members", "updates", "invites", "activity"];
const schema = "syncroom_v2_private";
// Legacy conversion creates neither saved versions nor restore receipts.
// Keep the original digest compatible and avoid hashing large version payloads.
// Check receipts first because each also references a saved version.
const versionTables = ["version_restores", "named_versions"];
const requireEmptyVersions = versionTables
  .map(
    (table) =>
      `if exists(select from ${schema}.${table}) then raise exception 'Target changed: ${table}. Reconcile before proceeding.'; end if;`,
  )
  .join("\n");
// Reject string flags such as "false" before choosing SQL or interpolating values.
function requireBoolean(name, value) {
  if (typeof value !== "boolean")
    throw new TypeError(name + " must be boolean");
}

function sources(append) {
  return [...tables, ...(append ? ["yjs_updates"] : [])];
}

// No Auth profiles, password hashes, or invitation tokens leave the database.
export function inventory(append) {
  requireBoolean("append", append);
  return `select coalesce(jsonb_agg(jsonb_build_object(
'id',r.id,'owner',r.created_by,'title',r.title,'snapshot',d.state,
'members',(select jsonb_agg(jsonb_build_array(m.user_id,m.role) order by m.user_id)
from public.room_members m where m.room_id=r.id),
'updates',${append ? "coalesce((select jsonb_agg(u.state order by u.sequence) from public.yjs_updates u where u.room=r.id),'[]')" : "'[]'::jsonb"}
) order by r.id),'[]') from public.rooms r left join public.yjs_documents d on d.room=r.id`;
}
function json(value) {
  return (
    "convert_from(decode('" +
    Buffer.from(JSON.stringify(value)).toString("base64") +
    "','base64'),'UTF8')::jsonb"
  );
}
function locks(append) {
  // Re-read committed rows after the advisory lock, even if the operator's
  // session defaults to a transaction-wide snapshot.
  return `begin isolation level read committed;
set local lock_timeout='5s';
set local search_path=pg_catalog,syncroom_v2_private;
-- Serialize the cutover and rollback against in-flight RPCs before locking tables.
do $$ begin perform pg_advisory_xact_lock(736427, 2); end $$;
lock table ${sources(append)
    .map((t) => "public." + t)
    .concat([...v2, ...versionTables].map((t) => schema + "." + t))
    .join(",")} in access exclusive mode;
do $$ begin if (to_regclass('public.yjs_updates') is not null) <> ${append} then raise exception 'History schema changed'; end if; end $$;`;
}
// The optional live-sync-v2.sql adds a random topic, which is not room data.
const fingerprint =
  "sha256(convert_to(jsonb_build_array(" +
  v2
    .map(
      (t) =>
        "(select jsonb_agg(to_jsonb(x)-'live_topic' order by to_jsonb(x)-'live_topic') from " +
        schema +
        "." +
        t +
        " x)",
    )
    .join(",") +
  ")::text,'UTF8'))";
/** Default to the production host ceiling. Larger documents need a different host. */
export function plan(rows, append, { commit = false, host = "vercel" } = {}) {
  requireBoolean("append", append);
  requireBoolean("commit", commit);
  if (!["vercel", "node"].includes(host)) throw Error("Unknown target host");
  if (!rows.length) throw Error("No legacy rooms");
  const mapped = rows.map((row) => {
    const { id, owner, members, snapshot, updates } = row;
    if (
      !id ||
      !members ||
      members.filter(([, role]) => role === "owner").length !== 1 ||
      !members.some(([uid, role]) => uid === owner && role === "owner") ||
      members.some(([, role]) => !["owner", "member"].includes(role))
    )
      throw Error("Review legacy membership");
    if (!snapshot && !updates.length)
      throw Error("Missing history. Confirm empty rooms separately.");
    const title = legacyTitle(snapshot, updates) ?? row.title;
    if (!title.trim() || [...title].length > 120) throw Error("Review title");
    const state = convertLegacy(snapshot, updates);
    if (host === "vercel" && Buffer.from(state, "base64").length > 3_000_000)
      throw Error(
        "Converted document exceeds the Vercel room limit. Preserve the original and review hosting.",
      );
    return {
      source: id,
      target: createHash("sha256")
        .update("syncroom-v2:" + id)
        .digest("hex")
        .slice(0, 12),
      title,
      state,
    };
  });
  return `${locks(append)}
set local timezone='UTC';
do $$ begin
 -- The room-driven inventory cannot see unattached history. Check under
 -- the same exclusive locks before creating a map or fencing any writers.
 if exists(select from public.yjs_documents d where not exists(select from public.rooms r where r.id=d.room))
 ${append ? "or exists(select from public.yjs_updates u where not exists(select from public.rooms r where r.id=u.room))" : ""}
 then raise exception 'Orphaned legacy history. Reconcile before cutover.'; end if;
 if exists(select from public.room_members m left join auth.users u on u.id=m.user_id
    where u.id is null or u.email_confirmed_at is null or nullif(btrim(u.email),'') is null)
 then raise exception 'Legacy member cannot sign in. Review Auth before cutover.'; end if;
 if (${inventory(append)}) is distinct from ${json(rows)} then raise exception 'Source changed. Replan.'; end if;
 if exists(select from rooms) then raise exception 'Target already populated'; end if;
 ${requireEmptyVersions}
end $$;
create table syncroom_v2_private.legacy_map(source text primary key,target text unique not null,baseline bytea,had_updates boolean not null);
revoke all on legacy_map from public,anon,authenticated,service_role;
create function syncroom_v2_private.legacy_frozen() returns trigger language plpgsql as $$
begin raise exception 'Legacy writes frozen. Keep the tab open and export unsaved edits.'; end $$;
${sources(append)
  .map(
    (t) =>
      "create trigger syncroom_cutover before insert or update or delete or truncate on public." +
      t +
      " for each statement execute function legacy_frozen();",
  )
  .join("\n")}
create temp table converted on commit drop as select * from jsonb_to_recordset(${json(mapped)}) as x(source text,target text,title text,state text);
insert into legacy_map(source,target,had_updates) select source,target,${append} from converted;
insert into rooms(id,owner_id,title,state)
select c.target,r.created_by,c.title,decode(c.state,'base64') from converted c join public.rooms r on r.id=c.source;
insert into members select c.target,m.user_id,case m.role when 'member' then 'editor' else m.role end
from public.room_members m join converted c on c.source=m.room_id;
insert into updates(room_id,version,actor,payload) select id,0,owner_id,state from rooms;
do $$ begin
if (select count(*) from members)<>(select count(*) from public.room_members)
 or (select count(*) from rooms)<>(select count(*) from public.rooms)
 or exists(select from converted c join rooms r on r.id=c.target where r.title<>c.title or r.state<>decode(c.state,'base64'))
then raise exception 'Copy mismatch'; end if; end $$;
update legacy_map set baseline=${fingerprint};
select count(*) from legacy_map;
${commit ? "commit" : "rollback"};`;
}

// Stop and drain both apps first. Never discard diverging v2 history.
export function rollback(append) {
  requireBoolean("append", append);
  return `${locks(append)}
set local timezone='UTC';
do $$ begin
 ${requireEmptyVersions}
 if not exists(select from legacy_map) or exists(select from legacy_map where baseline is distinct from ${fingerprint}) then raise exception 'Target changed. Reconcile before rollback.'; end if;
end $$;
revoke execute on function public.syncroom_v2(uuid,jsonb) from service_role;
${sources(append)
  .map((t) => "drop trigger syncroom_cutover on public." + t + ";")
  .join("\n")}
commit;`;
}
