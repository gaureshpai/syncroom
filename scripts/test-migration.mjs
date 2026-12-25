import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Y from "yjs";
import { convertLegacy, legacyTitle } from "./legacy-content.mjs";
import { inventory, plan, rollback } from "./legacy-migration.mjs";
import {
  editor,
  liveSync,
  owner,
  rpcQuery,
  sql,
  withDatabase,
} from "./postgres-fixture.mjs";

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
function inject(transaction, statements) {
  const start = "begin isolation level read committed;";
  assert.ok(transaction.startsWith(start));
  return start + " " + statements + transaction.slice(start.length);
}
async function rehearsal(append) {
  const { doc, query, source, rows } = await seedLegacy(append);
  for (const value of ["false", "true", 0, 1, null]) {
    assert.throws(() => inventory(value), /append must be boolean/);
    assert.throws(() => plan(rows, value), /append must be boolean/);
    assert.throws(() => rollback(value), /append must be boolean/);
    assert.throws(
      () => plan(rows, append, { commit: value }),
      /commit must be boolean/,
    );
  }
  assert.match(plan(rows, append, { commit: false }), /rollback;$/);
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
    assert.rejects(sql(inject(apply, fault)), reason);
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
    sql(inject(apply, "update public.rooms set title='changed';")),
    /Source changed/,
  );
  await assert.rejects(
    sql(apply.replace("commit;", "select 1/0;commit;")),
    /division by zero/,
  );
  await sql("update public.rooms set title=title");
  const readiness =
    "select public.syncroom_v2(null, '{\"action\":\"cutover\"}'::jsonb)->>'fenced'";
  assert.equal(await sql(readiness), "false");
  await sql(apply);
  assert.equal(await sql(readiness), "true");
  await sql(
    append
      ? "alter table public.yjs_updates rename to displaced_updates"
      : "create table public.yjs_updates(id int)",
  );
  assert.equal(await sql(readiness), "false");
  await sql(
    append
      ? "alter table public.displaced_updates rename to yjs_updates"
      : "drop table public.yjs_updates",
  );
  assert.equal(await sql(readiness), "true");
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
  const roomId = await sql("select id from syncroom_v2_private.rooms");
  const versionId = crypto.randomUUID();
  const save = rpcQuery(owner, {
    action: "saveVersion",
    roomId,
    name: "After migration",
    versionId,
  });
  const restore = rpcQuery(owner, {
    action: "restoreVersion",
    roomId,
    versionId,
    requestId: crypto.randomUUID(),
  });
  // Exercise the real RPCs. Inject writes inside a disposable transaction so
  // even a regression that permits rollback cannot unfreeze this fixture.
  const rejectVersionChange = async (writes, reason) => {
    await assert.rejects(
      sql(
        inject(
          undo.replace("commit;", "rollback;"),
          `do $test$ begin
            if (${save}->>'ok') is distinct from 'true' then raise exception 'Save failed'; end if;
            if not exists(
              select from syncroom_v2_private.activity where action='saved a version'
            ) then raise exception 'Expected a saved version and activity'; end if;
            ${writes}
          end $test$;`,
        ),
      ),
      reason,
    );
  };
  // Isolate the indirect activity signal from the version row itself.
  await rejectVersionChange(
    "delete from syncroom_v2_private.named_versions;",
    /Target changed\. Reconcile/,
  );
  await rejectVersionChange(
    "delete from syncroom_v2_private.activity;",
    /Target changed: named_versions/,
  );
  // Restore has a foreign key to a saved version. Require its own refusal
  // before other changed tables can mask a missing restore check.
  await rejectVersionChange(
    `if (${restore}->>'roomId') is null then raise exception 'Restore failed'; end if;
     if not exists(
       select from syncroom_v2_private.activity where action='restored a saved version'
     ) then raise exception 'Expected a restored copy and activity'; end if;
     delete from syncroom_v2_private.activity;`,
    /Target changed: version_restores/,
  );
  assert.equal(await sql(readiness), "true");
  assert.equal(
    await sql(
      "select has_function_privilege('service_role','public.syncroom_v2(uuid,jsonb)','execute')",
    ),
    "t",
  );
  await assert.rejects(
    sql(inject(undo, "update syncroom_v2_private.rooms set title='new';")),
    /Target changed/,
  );
  await assert.rejects(sql("delete from public.room_members"), /frozen/);
  for (const isolation of ["repeatable read", "serializable"]) {
    assert.equal(
      await sql(`begin isolation level ${isolation}; set local role service_role;
        select ${save}->>'status'; commit;`),
      "503",
    );
  }
  // The optional SQL may arrive after conversion. Rollback must still match.
  await sql(liveSync);
  const stale =
    "select " +
    rpcQuery(owner, { action: "create", title: "Stale", state: target.state }) +
    "->>'status'";
  // Both RPCs must have passed EXECUTE and queued before rollback commits.
  const [, queued, queuedSave] = await Promise.all([
    sql(
      undo.replace(
        "commit;",
        // A replacement string would collapse PostgreSQL's $$ delimiter into $.
        () => waitFor("not granted and mode='ShareLock'", 2) + " commit;",
      ),
    ),
    sql(
      waitFor("granted and mode='ExclusiveLock'") +
        " set role service_role; " +
        stale,
    ),
    sql(
      waitFor("granted and mode='ExclusiveLock'") +
        ` set role service_role; select ${save}->>'status'`,
    ),
  ]);
  assert.equal(queued, "503", "queued write must recheck after rollback");
  assert.equal(queuedSave, "503", "queued save must recheck after rollback");
  assert.equal(
    await sql("select count(*) from syncroom_v2_private.named_versions"),
    "0",
  );
  assert.equal(await sql(stale), "503");
  assert.equal(
    await sql("select count(*) from syncroom_v2_private.rooms"),
    "1",
  );
  assert.equal(await sql(readiness), "false");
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
    "dry run, stale plan, atomic abort, retry, equivalence, fence, offline recovery, activity, version and restore guards, queued write rejection and guarded rollback",
  );
}
function waitFor(condition, count = 1) {
  return `do $$ begin
    for i in 1..400 loop
      if (select count(*) from pg_locks where locktype='advisory' and classid=736427 and objid=2 and ${condition}) >= ${count} then return; end if;
      perform pg_sleep(0.05);
    end loop;
    raise exception 'Rollback lock rendezvous timed out'; end $$;`;
}

// Commit a genuine save only after rollback has tried to acquire its lock.
// A snapshot taken before the wait would incorrectly allow reversal.
async function writerFirst(append) {
  const { rows } = await seedLegacy(append);
  await sql(plan(rows, append, { commit: true }));
  const roomId = await sql("select id from syncroom_v2_private.rooms");
  const save = rpcQuery(owner, {
    action: "saveVersion",
    roomId,
    versionId: crypto.randomUUID(),
    name: "In flight",
  });
  const [saved] = await Promise.all([
    sql(`begin; set local role service_role; select ${save}->>'ok';
      ${waitFor("not granted and mode='ExclusiveLock'")} commit;`),
    assert.rejects(
      sql(`set default_transaction_isolation='repeatable read';
        ${waitFor("granted and mode='ShareLock'")}
        ${rollback(append)}`),
      /Target changed: named_versions/,
    ),
  ]);
  assert.equal(saved, "true");
  assert.equal(
    await sql("select count(*) from syncroom_v2_private.named_versions"),
    "1",
  );
  await assert.rejects(sql("update public.rooms set title=title"), /frozen/);
  assert.equal(
    await sql(`set role service_role; select ${save}->>'ok'`),
    "true",
  );
  console.log(
    "PASS writer-first save under Repeatable Read default",
    append ? "append" : "snapshot",
  );
}

async function freshStart() {
  const script = readFileSync(
    new URL("../supabase/fresh-start.sql", import.meta.url),
    "utf8",
  );
  await seedLegacy(true);
  await sql(
    `insert into public.rooms values ('empty','Unused','${owner}');
     insert into public.room_members values ('empty','${owner}','owner')`,
  );
  const before = await sql(inventory(true));
  const fenced = `select ${rpcQuery(null, { action: "cutover" })}->>'fenced'`;
  const create = rpcQuery(owner, {
    action: "create",
    title: "New",
    state: encode(new Y.Doc()),
  });
  assert.equal(await sql(fenced), "false");
  await assert.rejects(
    sql(`select ${create};` + script),
    /Target already populated/,
  );
  await sql("delete from syncroom_v2_private.rooms");
  await sql(script.replace(/commit;\s*$/, "rollback;"));
  assert.equal(await sql(fenced), "false");
  await sql(script);
  await assert.rejects(sql(script), /already initialized/);
  assert.equal(await sql(`set role service_role; ${fenced}`), "true");
  assert.equal(
    await sql(`select ${rpcQuery(owner, { action: "list" })}->'rooms'`),
    "[]",
  );
  for (const table of [
    "rooms",
    "room_members",
    "room_changelog",
    "room_invites",
    "yjs_documents",
    "yjs_updates",
  ]) {
    await assert.rejects(
      sql(`delete from public.${table} where false`),
      /frozen/,
    );
    await sql(`alter table public.${table} disable trigger syncroom_cutover`);
    assert.equal(await sql(fenced), "false");
    assert.equal(await sql(`select ${create}->>'status'`), "503");
    await sql(`alter table public.${table} enable trigger syncroom_cutover`);
  }
  assert.equal(
    await sql(`set role service_role; select ${create} ? 'room'`),
    "t",
  );
  assert.equal(await sql(inventory(true)), before);
  await sql("delete from syncroom_v2_private.fresh_start");
  assert.equal(await sql(fenced), "false");
  console.log("PASS fresh start, six fences, no conversion, source preserved");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await withDatabase(freshStart);
  for (const append of [false, true]) {
    await withDatabase(() => writerFirst(append));
    await withDatabase(() => rehearsal(append));
  }
}
