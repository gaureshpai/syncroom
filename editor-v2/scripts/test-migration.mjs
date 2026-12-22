import assert from "node:assert/strict";
import * as Y from "yjs";
import { owner, editor, sql, withDatabase } from "./postgres-fixture.mjs";
import { inventory, plan, rollback } from "./legacy-migration.mjs";
import { convertLegacy, legacyTitle } from "./legacy-content.mjs";
const encode = (doc, vector) =>
  Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
function visible(state) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(state, "base64"));
  return doc
    .getXmlFragment("content")
    .toArray()
    .map((p) =>
      p
        .toArray()
        .flatMap((t) => t.toDelta().map((r) => r.insert))
        .join(""),
    )
    .join("\n");
}
import { pathToFileURL } from "node:url";

/** Populate only the disposable postgres-fixture database, never a supplied DSN. */
export async function seedLegacy(append) {
  const doc = new Y.Doc();
  doc.getText("document").insert(0, "Hello 🌎\n\n  Last line ");
  doc.getMap("metadata").set("title", "Writer's first title");
  const base = encode(doc);
  const vector = Y.encodeStateVector(doc);
  doc.getText("document").insert(0, "Start ");
  doc.getMap("metadata").set("title", "Revised 🌱");
  const update = encode(doc, vector);
  await sql(`alter table public.rooms add column title text, add column created_by uuid references auth.users;
 update public.rooms set title='old',created_by='${owner}';
 create table public.room_members(room_id text,user_id uuid,role text);
 insert into public.room_members values ('legacy','${owner}','owner'),('legacy','${editor}','member');
 create table public.yjs_documents(room text primary key,state text);
 insert into public.yjs_documents values ('legacy','${append ? base : encode(doc)}');
 create table public.room_invites(id int); create table public.room_changelog(id int);
 ${append ? "create table public.yjs_updates(sequence bigint,room text,state text); insert into public.yjs_updates values(1,'legacy','" + update + "');" : ""}`);
  const query = inventory(append);
  const source = await sql(query);
  const rows = JSON.parse(source);
  return { doc, query, source, rows };
}
async function rehearsal(append) {
  const { doc, query, source, rows } = await seedLegacy(append);
  const auth = await sql(
    "select jsonb_agg(to_jsonb(u) order by id) from auth.users u",
  );
  const untouched = async () => {
    assert.equal(await sql(query), source);
    assert.equal(
      await sql("select jsonb_agg(to_jsonb(u) order by id) from auth.users u"),
      auth,
    );
  };
  assert.equal(await sql(plan(rows, append)), "1");
  assert.equal(
    await sql("select count(*) from syncroom_v2_private.rooms"),
    "0",
  );
  await untouched();
  const apply = plan(rows, append, { commit: true });
  // Each injected fault is rolled back by PostgreSQL when the planner aborts.
  const rejectFault = (fault, reason) =>
    assert.rejects(sql(apply.replace("begin;", "begin; " + fault)), reason);
  await rejectFault(
    "insert into public.yjs_documents values('orphan','AA==');",
    /Orphaned legacy history/,
  );
  if (append)
    await rejectFault(
      "insert into public.yjs_updates values(2,'orphan','AA==');",
      /Orphaned legacy history/,
    );
  await rejectFault(
    `update auth.users set email_confirmed_at=null where id='${editor}';`,
    /Legacy member cannot sign in/,
  );
  await untouched();
  if (!append) {
    const large = new Y.Doc();
    large.getText("document").insert(0, "x".repeat(3_000_001));
    const oversized = [{ ...rows[0], snapshot: encode(large) }];
    assert.throws(() => plan(oversized, false), /Vercel room limit/);
    assert.doesNotThrow(() => plan(oversized, false, { host: "node" }));
  }
  await assert.rejects(
    sql(
      apply.replace(
        "begin;",
        "begin; update public.rooms set title='changed';",
      ),
    ),
    /Source changed/,
  );
  await assert.rejects(
    sql(apply.replace("commit;", "select 1/0;commit;")),
    /division by zero/,
  );
  await sql("update public.rooms set title=title");
  await sql(apply);
  await assert.rejects(sql(apply), /already populated/);
  await untouched();
  const target = JSON.parse(
    await sql(
      "select json_build_object('title',title,'state',replace(encode(state,'base64'),chr(10),'')) from syncroom_v2_private.rooms",
    ),
  );
  assert.equal(target.title, doc.getMap("metadata").get("title"));
  assert.equal(visible(target.state), doc.getText("document").toString());
  assert.equal(
    await sql(
      "select count(*) from syncroom_v2_private.members where (user_id='" +
        owner +
        "' and role='owner') or (user_id='" +
        editor +
        "' and role='editor')",
    ),
    "2",
  );
  const saved = Y.encodeStateVector(doc);
  doc.getText("document").insert(0, "offline ");
  doc.getMap("metadata").set("title", "Offline revision");
  const offline = encode(doc, saved);
  await assert.rejects(
    sql("update public.yjs_documents set state='" + encode(doc) + "'"),
    /frozen/,
  );
  if (append)
    await assert.rejects(
      sql(
        "insert into public.yjs_updates values(2,'legacy','" + offline + "')",
      ),
      /frozen/,
    );
  await assert.rejects(sql("update public.rooms set title='late'"), /frozen/);
  const history = [...rows[0].updates, offline, offline];
  assert.equal(
    visible(convertLegacy(rows[0].snapshot, history)),
    doc.getText("document").toString(),
  );
  assert.equal(legacyTitle(rows[0].snapshot, history), "Offline revision");
  await untouched();
  const undo = rollback(append);
  await assert.rejects(
    sql(
      undo.replace(
        "begin;",
        "begin; update syncroom_v2_private.rooms set title='new';",
      ),
    ),
    /Target changed/,
  );
  await assert.rejects(sql("delete from public.room_members"), /frozen/);
  await sql(undo);
  await untouched();
  assert.equal(
    await sql(
      "select has_function_privilege('service_role','public.syncroom_v2(uuid,jsonb)','execute')",
    ),
    "f",
  );
  assert.equal(
    await sql("select count(*) from syncroom_v2_private.rooms"),
    "1",
  );
  await sql("update public.rooms set title=title");
  console.log(
    "PASS",
    append ? "append" : "snapshot",
    "dry run, stale plan, atomic abort, retry, equivalence, fence, offline recovery and guarded rollback",
  );
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  for (const append of [false, true])
    await withDatabase(() => rehearsal(append));
