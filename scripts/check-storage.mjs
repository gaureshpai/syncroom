import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { editorVersion } from "../lib/editor-version.ts";

const db = new DatabaseSync(process.env.SYNCROOM_DB, { readOnly: true });
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
const room = db
  .prepare("SELECT id,state FROM rooms WHERE title='Restart witness'")
  .get();
assert.ok(room?.state.length);
if (process.argv.includes("--restart")) {
  const url = "http://127.0.0.1:3000/api/local";
  for (let n = 0; n < 30; n++) {
    if (
      await fetch("http://127.0.0.1:3000/api/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(500);
  }
  const request = (body, cookie = "") =>
    fetch(url, {
      method: "POST",
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const login = await request({
    action: "login",
    email: "restart@example.org",
    password: "test-only-password",
  });
  assert.ok(login.ok);
  const { user } = await login.json();
  const read = await request(
    {
      action: "sync",
      editorVersion,
      roomId: room.id,
      clientId: "restart",
      userId: user.id,
    },
    login.headers.get("set-cookie").split(";")[0],
  );
  assert.equal(read.status, 200);
  const { update, role } = await read.json();
  assert.equal(role, "owner");
  const Y = await import("yjs");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(update, "base64"));
  assert.equal(
    doc.getXmlFragment("content").toString(),
    "<paragraph>Still here after restart</paragraph>",
  );
  console.log(
    "Fresh login and persisted Yjs content verified after Docker restart",
  );
}
db.close();
