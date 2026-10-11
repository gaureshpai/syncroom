import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { database, identity, member, outsider, owner } from "./database";

test("room RPCs enforce credentials, membership, event bounds and role visibility", async () => {
  const db = await database();
  const roomAccess = randomUUID();
  try {
    await identity(db, owner);
    await db.query("select public.create_room('abcdefgh', 'Notes', $1)", [
      roomAccess,
    ]);
    for (const args of [
      [null, "Notes", roomAccess],
      ["ijklmnop", null, roomAccess],
      ["ijklmnop", "Notes", null],
    ]) {
      await assert.rejects(
        db.query("select public.create_room($1, $2, $3)", args),
      );
    }
    await identity(db, outsider);
    await assert.rejects(
      db.query("select public.join_room('abcdefgh', null)"),
      /incorrect/,
    );
    await assert.rejects(
      db.query("select public.join_room('abcdefgh', 'wrong')"),
      /incorrect/,
    );
    await assert.rejects(
      db.query("select public.get_room_snapshot('abcdefgh')"),
      /not a member/,
    );
    await identity(db, member);
    await db.query("select public.join_room('abcdefgh', $1)", [
      roomAccess,
    ]);
    const snapshot = await db.query<{
      value: { role: string; title: string; changelog: unknown[] };
    }>("select public.get_room_snapshot('abcdefgh') as value");
    assert.equal(snapshot.rows[0].value.role, "member");
    await assert.rejects(
      db.query(
        "select public.record_room_event('abcdefgh', 'invite_sent', '{}')",
      ),
      /Unsupported/,
    );
    await assert.rejects(
      db.query(
        "select public.record_room_event('abcdefgh', 'document_edited', '[]')",
      ),
      /small object/,
    );
    await assert.rejects(
      db.query(
        "select public.record_room_event('abcdefgh', 'document_edited', $1::jsonb)",
        [JSON.stringify({ a: "x".repeat(5000) })],
      ),
      /small object/,
    );
    await db.query(
      "select public.record_room_event('abcdefgh', 'room_renamed', '{\"title\":\"Renamed\"}')",
    );
    await db.exec(
      "insert into public.room_changelog (room_id, user_id, action) select 'abcdefgh', '" +
        member +
        "', 'document_edited' from generate_series(1, 120)",
    );
    const result = await db.query<{
      value: { title: string; changelog: unknown[] };
    }>("select public.get_room_snapshot('abcdefgh') as value");
    assert.equal(result.rows[0].value.title, "Renamed");
    assert.equal(result.rows[0].value.changelog.length, 100);
    await db.exec("set role authenticated");
    assert.equal(
      (await db.query("select id, title from public.rooms")).rows.length,
      1,
    );
    await assert.rejects(
      db.query("select password_hash from public.rooms"),
      /permission denied/,
    );
    await db.exec("reset role");
    await identity(db, owner);
    assert.equal(
      (
        await db.query<{ value: { role: string } }>(
          "select public.get_room_snapshot('abcdefgh') as value",
        )
      ).rows[0].value.role,
      "owner",
    );
  } finally {
    await db.close();
  }
});

test("invitation acceptance requires the addressed user and cannot replay", async () => {
  const db = await database();
  const roomAccess = randomUUID();
  try {
    await identity(db, owner);
    await db.query("select public.create_room('abcdefgh', 'Notes', $1)", [
      roomAccess,
    ]);
    await assert.rejects(
      db.query("select public.create_room_invite('abcdefgh', null)"),
      /valid email/,
    );
    const result = await db.query<{ value: { token: string } }>(
      "select public.create_room_invite('abcdefgh', 'member@example.com') as value",
    );
    const token = result.rows[0].value.token;
    await identity(db, outsider);
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [token]),
      /another email/,
    );
    await identity(db, member);
    await db.query("select public.accept_room_invite($1)", [token]);
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [token]),
      /invalid/,
    );
  } finally {
    await db.close();
  }
});
