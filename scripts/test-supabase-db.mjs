import assert from "node:assert/strict";
import * as Y from "yjs";
import {
  editor,
  guest,
  migration,
  other,
  owner,
  rpcQuery,
  sql,
  withDatabase,
} from "./postgres-fixture.mjs";

async function call(actor, input, status = 200) {
  const result = JSON.parse(
    await sql(`set role service_role; select ${rpcQuery(actor, input)};`),
  );
  assert.equal(result.status ?? 200, status, JSON.stringify({ input, result }));
  return result;
}

const bytes = (data) => Buffer.from(data).toString("base64");
const encode = (doc) => bytes(Y.encodeStateAsUpdate(doc));
const restore = (state) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(state, "base64"));
  return doc;
};

async function verify() {
  const initial = new Y.Doc();
  initial.getXmlFragment("content").insert(0, [new Y.XmlElement("paragraph")]);
  const { room } = await call(owner, {
    action: "create",
    title: "First draft",
    state: encode(initial),
    password: "fixture",
  });
  const roomId = room.id;
  const action = (actor, op, args = {}, status = 200) =>
    call(actor, { action: op, roomId, ...args }, status);
  const invite = (email, role = "viewer", status) =>
    action(owner, "invite", { email, role }, status);
  const access = (userId, role, status) =>
    action(owner, "access", { userId, role }, status);
  const join = (actor, link, status) => action(actor, "join", link, status);
  const sync = (actor, writing = false, status) =>
    action(actor, "sync", { clientId: "tab", writing }, status);

  // Simulate an earlier installation with an unbound invitation.
  await sql(
    `
    alter table syncroom_v2_private.invites drop column recipient_email;
    insert into syncroom_v2_private.invites(token_hash,room_id,role)
      values(sha256(convert_to('old','UTF8')),'${roomId}','editor');
  ` +
      migration +
      migration,
  );
  assert.equal(await sql("select id from public.rooms;"), "legacy");
  assert.equal(
    await sql(`
    select has_function_privilege('anon','public.syncroom_v2(uuid,jsonb)','execute'),
           has_function_privilege('authenticated','public.syncroom_v2(uuid,jsonb)','execute'),
           has_schema_privilege('authenticated','syncroom_v2_private','usage'),
           has_function_privilege('service_role','public.syncroom_v2(uuid,jsonb)','execute');
  `),
    "f|f|f|t",
  );
  assert.equal(
    await sql(
      `set role service_role; select public.syncroom_v2(null,'{"action":"health"}')->>'ok';`,
    ),
    "true",
  );
  await join(editor, { token: "old" }, 403);
  await sync(editor, false, 403);
  for (let i = 0; i < 5; i++) await join(editor, { password: "wrong" }, 401);
  await join(editor, { password: "fixture" }, 429);
  await sync(owner);
  await sql(
    "update syncroom_v2_private.password_attempts set started=now()-interval '61 seconds';",
  );
  await join(editor, { password: "fixture" });
  await action(editor, "delete", {}, 403);
  await action(
    editor,
    "invite",
    { email: "guest@example.org", role: "editor" },
    403,
  );
  await access(owner, "remove", 400);
  for (const email of [undefined, "", "not-an-email", " OWNER@example.org "])
    await invite(email, "viewer", 400);
  const mail = await invite("other@example.org");
  await action(editor, "claimMail", mail, 403);
  const claims = await Promise.all(
    [1, 2].map(async () =>
      JSON.parse(
        await sql(
          "set role service_role; select " +
            rpcQuery(owner, { action: "claimMail", roomId, ...mail }) +
            ";",
        ),
      ),
    ),
  );
  assert.equal(claims.filter((c) => c.email === "other@example.org").length, 1);
  assert.equal(claims.filter((c) => c.status === 403).length, 1);
  const expired = await invite("other@example.org");
  await sql(
    "update syncroom_v2_private.invites set expires_at=now()-interval '1 day';",
  );
  await join(other, expired, 403);
  await action(owner, "claimMail", expired, 403);
  const ledger = "syncroom_v2_private.invitation_attempts";
  await sql(
    `insert into ${ledger}(sender) select '${owner}' from generate_series(1,18);`,
  );
  await invite("guest@example.org", "viewer", 429);
  await sql(`update ${ledger} set attempted=now()-interval '2 minutes';
  insert into ${ledger}(sender,attempted) select '${owner}',now()-interval '2 minutes' from generate_series(1,80);`);
  await invite("other@example.org", "viewer", 429);
  await sql(`update ${ledger} set attempted=now()-interval '2 hours';`);
  const held = await invite("guest@example.org");
  await sql(`update ${ledger} set attempted=now()-interval '2 hours';
    insert into ${ledger}(sender,delivery) select '${owner}',true from generate_series(1,20);`);
  await action(owner, "claimMail", held, 429);
  await sql(`update ${ledger} set attempted=now()-interval '2 minutes';
    insert into ${ledger}(sender,delivery,attempted) select '${owner}',true,now()-interval '2 minutes' from generate_series(1,80);`);
  await action(owner, "claimMail", held, 429);
  await sql(`update ${ledger} set attempted=now()-interval '2 hours';`);
  assert.equal(
    (await action(owner, "claimMail", held)).email,
    "guest@example.org",
  );
  const replaced = await invite("guest@example.org", "editor");
  const link = await invite(" Guest@Example.Org ");
  await join(other, { ...link, email: "guest@example.org" }, 403);
  await join(guest, link, 401);
  await sql(
    `update auth.users set email_confirmed_at=now() where id='${guest}';`,
  );
  await join(guest, replaced, 403);
  assert.equal((await join(guest, link)).room.role, "viewer");
  assert.equal((await join(guest, link)).room.role, "viewer");
  await join(other, link, 403);
  await access(guest, "viewer");
  await join(guest, link, 403);
  await sync(guest, true, 403);
  await sql(
    `update auth.users set email_confirmed_at=null where id='${guest}';`,
  );
  await sync(guest, false, 401);
  await sql(
    `update auth.users set email_confirmed_at=now() where id='${guest}';`,
  );
  console.log(
    "PASS migration, permissions, confirmed recipients, mismatched addresses, replay",
  );

  const base = await sync(owner);
  const second = await sync(editor);
  assert.equal(second.state, base.state);
  assert.ok(second.peers.some((p) => p.id === owner));
  const edits = [owner, editor].map((actor, index) => {
    const doc = restore(base.state);
    const vector = Y.encodeStateVector(doc);
    const text = new Y.XmlText();
    doc.getXmlFragment("content").get(0).insert(0, [text]);
    text.insert(0, index ? "B" : "A");
    return {
      actor,
      input: {
        action: "commit",
        roomId,
        version: base.version,
        state: encode(doc),
        update: bytes(Y.encodeStateAsUpdate(doc, vector)),
      },
    };
  });
  await call(guest, edits[0].input, 403);
  // Each psql invocation owns a different backend. Both propose version zero.
  // Keep the winning transaction open briefly while its competitor arrives.
  const replies = await Promise.all(
    edits.map(async ({ actor, input }) =>
      JSON.parse(
        await sql(`
    begin;
    set local role service_role;
    select jsonb_build_object('pid',pg_backend_pid(),'result',${rpcQuery(actor, input)});
    select pg_sleep(0.3);
    commit;
  `),
      ),
    ),
  );
  assert.notEqual(replies[0].pid, replies[1].pid);
  const loser = replies.findIndex((r) => r.result.status === 409);
  assert.ok(loser >= 0);
  assert.equal(replies[1 - loser].result.version, 1);
  const current = await sync(owner);
  assert.equal(current.state, edits[1 - loser].input.state);
  const merged = restore(current.state);
  const retry = edits[loser];
  Y.applyUpdate(merged, Buffer.from(retry.input.update, "base64"));
  const commit = {
    ...retry.input,
    version: current.version,
    state: encode(merged),
  };
  // Force an error after log insertion and make sure the transaction unwinds.
  await assert.rejects(
    sql(`
    begin;
    create function pg_temp.fail_write() returns trigger language plpgsql as $$
    begin raise exception 'fixture failure'; end $$;
    create trigger fail_write before update on syncroom_v2_private.rooms for each row execute function pg_temp.fail_write();
    select ${rpcQuery(retry.actor, commit)};
  `),
    /fixture failure/,
  );
  assert.equal((await sync(owner)).version, 1);
  assert.equal(
    await sql("select count(*) from syncroom_v2_private.updates;"),
    "2",
  );
  assert.equal((await call(retry.actor, commit)).version, 2);
  assert.deepEqual(await call(retry.actor, { ...commit, version: 2 }), {
    version: 2,
    duplicate: true,
  });
  const final = await sync(guest);
  assert.equal(final.state, encode(merged));
  assert.match(
    merged.getXmlFragment("content").toString(),
    /^<paragraph>(AB|BA)<\/paragraph>$/,
  );
  const history = (
    await sql(
      "select encode(payload,'hex') from syncroom_v2_private.updates order by version;",
    )
  ).split(/\r?\n/);
  assert.equal(history.length, 3);
  const replay = new Y.Doc();
  for (const batch of history) Y.applyUpdate(replay, Buffer.from(batch, "hex"));
  assert.equal(encode(replay), final.state);
  console.log(
    "PASS independent PostgreSQL connections, stale version retry, rollback, Yjs replay",
  );

  const stale = await invite("editor@example.org", "editor");
  const unrelated = await invite("other@example.org");
  await access(editor, "viewer");
  await call(editor, edits[0].input, 403);
  await join(editor, stale, 403);
  await join(other, unrelated);
  await access(editor, "remove");
  await join(editor, { password: "fixture" }, 403);
  await sync(editor, false, 403);
  await join(editor, await invite("editor@example.org", "editor"));
  assert.equal((await sync(editor)).role, "editor");
  const beforeLeave = await invite("editor@example.org");
  await action(editor, "leave");
  await join(editor, beforeLeave, 403);
  await action(owner, "rename", { title: "Final" });
  assert.equal((await action(guest, "list")).rooms[0].title, "Final");
  await action(owner, "delete");
  await sync(guest, false, 403);
  assert.equal(
    await sql("select count(*) from syncroom_v2_private.updates;"),
    "0",
  );
  console.log(
    "PASS revocation, targeted invalidation, regrant, leave, rename and cascade",
  );
}

await withDatabase(verify);
