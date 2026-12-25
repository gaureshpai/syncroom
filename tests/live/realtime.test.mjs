import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import {
  editor,
  other,
  owner,
  start,
  until,
} from "../../scripts/live-fixture.mjs";

const secret = "fixture-signing-secret-for-local-tests-only";
let app;
before(async () => {
  app = await start({ secret });
});
after(() => app.stop());

/** Join by hand with a given token, as a modified tab could. */
async function join(pass, topic, token, heard = () => {}) {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(pass.url, pass.key, {
    accessToken: async () => token,
  });
  await client.realtime.setAuth();
  const status = await new Promise((resolve) =>
    client
      .channel(topic, { config: { private: true } })
      .on("broadcast", { event: "*" }, (message) => heard(message.event))
      .subscribe(resolve),
  );
  const leave = async () => {
    await client.removeAllChannels();
    client.realtime.disconnect();
  };
  return { status, leave };
}
const listening = (count) =>
  until(
    () =>
      [...app.state.sockets].filter((s) => s.channels.size).length === count,
    count + " listeners",
  );
async function pair(role) {
  const roomId = await app.share(role);
  const a = app.tab(owner, roomId);
  const b = app.tab(editor, roomId);
  await Promise.all([a.saved(), b.saved()]);
  await listening(2);
  await wait(400);
  return { roomId, a, b };
}
async function closeAll(...tabs) {
  for (const tab of tabs) tab.close();
  await listening(0);
}

test("edits arrive on announcement, and idle tabs check far less often", async () => {
  const { a, b } = await pair();
  const delays = [];
  for (let i = 0; i < 15; i++) {
    const [from, to] = i % 2 ? [a, b] : [b, a];
    await wait(300);
    const began = performance.now();
    from.type(`(${i})`);
    await to.shows(`(${i})`, 5000);
    delays.push(performance.now() - began);
  }
  delays.sort((x, y) => x - y);
  console.log("delivery ms", delays.map(Math.round).join(" "));
  assert.ok(delays[7] < 600, "Median " + delays[7]);
  await wait(1000);
  const before = a.requests + b.requests;
  await wait(5000);
  assert.ok(a.requests + b.requests - before <= 3, "Idle tabs stay quiet");
  assert.equal(a.text(), b.text());
  await closeAll(a, b);
});

test("two people typing at once stay complete and in step", async () => {
  const { a, b } = await pair();
  await Promise.all(
    [a, b].map(async (tab, who) => {
      for (let i = 0; i < 40; i++) {
        tab.type(`[${who}:${i}]`);
        await wait(25);
      }
    }),
  );
  await Promise.all([a.shows("[1:39]"), b.shows("[0:39]")]);
  await Promise.all([a.saved(), b.saved()]);
  assert.equal(a.text(), b.text());
  for (const who of [0, 1])
    for (let i = 0; i < 40; i++)
      assert.equal(a.text().split(`[${who}:${i}]`).length, 2);
  await closeAll(a, b);
});

test("cursors and arrivals show up without waiting for the slow check", async () => {
  const { a, b } = await pair();
  b.move({ anchor: 1, head: 2 });
  await until(
    () => a.view.peers.some((p) => p.cursor?.head === 2),
    "cursor",
    2500,
  );
  await closeAll(a, b);
});

test("announcements carry no text, and the pass opens one room only", async () => {
  const { roomId, a, b } = await pair();
  const reply = await app.act(owner, "sync", {
    roomId,
    userId: owner.id,
    clientId: "probe",
    topic: "",
  });
  const [, body] = reply.live.token.split(".");
  const data = JSON.parse(Buffer.from(body, "base64url"));
  assert.equal(data.sub, undefined, "No user in the token");
  assert.ok(!JSON.stringify(data).includes(owner.id));
  assert.ok(data.exp - data.iat <= 300);
  assert.equal(data.syncroom_topic, reply.live.topic);
  assert.ok(!reply.live.topic.includes(roomId));
  // A second room's topic must refuse this token.
  const elsewhere = await app.act(owner, "sync", {
    roomId: await app.share(),
    userId: owner.id,
    clientId: "probe",
    topic: "",
  });
  for (const [topic, token, expected] of [
    [elsewhere.live.topic, reply.live.token, "CHANNEL_ERROR"],
    [reply.live.topic, reply.live.token + "x", "CHANNEL_ERROR"],
    [reply.live.topic, reply.live.token, "SUBSCRIBED"],
  ]) {
    const { status, leave } = await join(reply.live, topic, token);
    await leave();
    assert.equal(status, expected);
  }
  const sent = [];
  for (const { socket } of app.state.sockets) {
    const send = socket.send.bind(socket);
    socket.send = (text) => {
      sent.push(text);
      send(text);
    };
  }
  a.type("very private words");
  await b.shows("very private words");
  assert.ok(sent.some((text) => text.includes('"saved"')));
  assert.ok(!sent.some((text) => text.includes("private words")));
  assert.ok(!sent.some((text) => text.includes(owner.id)));
  await closeAll(a, b);
});

test("a removed member hears nothing more, and the others carry on", async () => {
  const { roomId, a, b } = await pair();
  await app.act(owner, "invite", {
    roomId,
    role: "editor",
    email: "other@example.org",
  });
  // Keep the socket open the way a modified tab could.
  const pass = (
    await app.act(editor, "sync", {
      roomId,
      userId: editor.id,
      clientId: "kept",
      topic: "",
    })
  ).live;
  const heard = [];
  const kept = await join(pass, pass.topic, pass.token, (e) => heard.push(e));
  assert.equal(kept.status, "SUBSCRIBED");
  await app.act(owner, "access", { roomId, userId: editor.id, role: "remove" });
  await until(() => b.view.status === "Disconnected", "removal", 3000);
  await until(() => heard.includes("access"), "last notice");
  heard.length = 0;
  await wait(500);
  a.type("after removal");
  await a.saved();
  await wait(500);
  assert.deepEqual(heard, []);
  await app.act(
    editor,
    "sync",
    { roomId, userId: editor.id, clientId: "kept", topic: "" },
    403,
  );
  // The owner moved to the new topic and still hears a new member.
  await app.share("editor", other, roomId);
  const c = app.tab(other, roomId);
  await c.shows("after removal");
  await wait(600);
  c.type("hello");
  await a.shows("hello", 2500);
  await kept.leave();
  await closeAll(a, b, c);
});

test("a downgrade reaches the tab at once and keeps its unsent edit", async () => {
  const { roomId, a, b } = await pair();
  b.offline = true;
  b.type("draft");
  await until(() => /Offline/.test(b.view.status), "offline");
  await app.act(owner, "access", { roomId, userId: editor.id, role: "viewer" });
  b.online();
  await until(() => b.view.role === "viewer", "viewer");
  assert.ok(!b.text().includes("draft"));
  assert.ok(!a.text().includes("draft"));
  await app.act(owner, "access", { roomId, userId: editor.id, role: "editor" });
  await a.shows("draft");
  await closeAll(a, b);
});

test("losing Realtime falls back to polling, and it comes back", async () => {
  const { a, b } = await pair();
  app.state.denySockets = true;
  for (const { socket } of app.state.sockets) socket.terminate();
  a.type("no socket");
  await b.shows("no socket", 10000);
  b.type("still fine");
  await a.shows("still fine", 10000);
  app.state.denySockets = false;
  b.offline = true;
  b.type("offline part");
  await until(() => /Offline/.test(b.view.status), "offline");
  a.loseReply = true;
  a.type("lost reply");
  b.online();
  await Promise.all([a.shows("offline part"), b.shows("lost reply")]);
  await Promise.all([a.saved(), b.saved()]);
  assert.equal(a.text(), b.text());
  assert.equal(a.text().split("lost reply").length, 2);
  await listening(2);
  await closeAll(a, b);
});

test("the pass can be signed with an imported private key", async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = { ...privateKey.export({ format: "jwk" }), kid: "fixture" };
  const names = [
    "SYNCROOM_REALTIME_SIGNING_KEY",
    "SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_URL",
  ];
  const prior = names.map((name) => process.env[name]);
  t.after(() =>
    names.forEach((name, i) => {
      if (prior[i] === undefined) delete process.env[name];
      else process.env[name] = prior[i];
    }),
  );
  process.env.SUPABASE_PUBLISHABLE_KEY = "public";
  process.env.SUPABASE_URL = "https://project.example";
  const { listenPass } = await import("../../lib/hosted/listen.ts");
  delete process.env.SYNCROOM_REALTIME_SIGNING_KEY;
  assert.equal(listenPass("t"), undefined);
  process.env.SYNCROOM_REALTIME_SIGNING_KEY = JSON.stringify(jwk);
  const [head, body, signature] = listenPass("t").token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url")), {
    alg: "ES256",
    typ: "JWT",
    kid: "fixture",
  });
  assert.ok(
    verify(
      "sha256",
      Buffer.from(head + "." + body),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  );
  const log = t.mock.method(console, "error", () => {});
  process.env.SYNCROOM_REALTIME_SIGNING_KEY = "{broken";
  assert.equal(listenPass("t"), undefined);
  assert.ok(!JSON.stringify(log.mock.calls[0].arguments).includes("{broken"));
});
