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
    await db.query("select public.join_room('abcdefgh', $1)", [roomAccess]);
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

test("invitation acceptance retries only the original recipient without duplicating grants", async () => {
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
    const retried = await db.query<{ value: { id: string; role: string } }>(
      "select public.accept_room_invite($1) as value",
      [token],
    );
    assert.equal(retried.rows[0].value.id, "abcdefgh");
    assert.equal(retried.rows[0].value.role, "member");
    assert.equal(
      (
        await db.query(
          "select * from public.room_changelog where action='member_joined'",
        )
      ).rows.length,
      1,
    );
    assert.equal(
      (
        await db.query("select * from public.room_members where user_id=$1", [
          member,
        ])
      ).rows.length,
      1,
    );
    // Another account cannot replay the token even if it acquires the same email.
    await db.query(
      "update auth.users set email='member@example.com' where id=$1",
      [outsider],
    );
    await identity(db, outsider);
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [token]),
      /invalid/,
    );
    await identity(db, member);
    await db.query("delete from public.room_members where user_id=$1", [
      member,
    ]);
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [token]),
      /invalid/,
    );
    assert.equal(
      (
        await db.query("select * from public.room_members where user_id=$1", [
          member,
        ])
      ).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});

test("invitation retries retain expiry, reject unbound historical grants and preserve owner roles", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query("select public.create_room('abcdefgh','Notes',$1)", [
      randomUUID(),
    ]);
    const invite = async (email: string) =>
      (
        await db.query<{ value: { token: string } }>(
          "select public.create_room_invite('abcdefgh',$1) as value",
          [email],
        )
      ).rows[0].value.token;
    const expired = await invite("member@example.com");
    await db.query(
      "update public.room_invites set expires_at=now()-interval '1 second'",
    );
    await identity(db, member);
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [expired]),
      /expired/,
    );
    await identity(db, owner);
    const token = await invite("owner@example.com");
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await db.query<{ value: { role: string } }>(
        "select public.accept_room_invite($1) as value",
        [token],
      );
      assert.equal(result.rows[0].value.role, "owner");
    }
    await db.query(
      "update public.room_invites set accepted_by=null where email='owner@example.com'",
    );
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [token]),
      /invalid/,
    );
    await db.query(
      "update public.room_invites set accepted_by=$1,expires_at=now()-interval '1 second' where email='owner@example.com'",
      [owner],
    );
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [token]),
      /expired/,
    );
  } finally {
    await db.close();
  }
});
