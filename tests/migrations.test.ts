import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { database, identity, owner } from "./database";

test("reviewed migrations upgrade the original schema and can be reapplied", async () => {
  const db = await database(
    await readFile("tests/fixtures/schema-before-audit.sql", "utf8"),
  );
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh','Original notes','password123')",
    );
    const files = (await readdir("supabase/migrations"))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    for (let pass = 0; pass < 2; pass++)
      for (const file of files)
        await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
    const room = await db.query<{ value: { title: string; role: string } }>(
      "select public.get_room_snapshot('abcdefgh') as value",
    );
    assert.equal(room.rows[0].value.title, "Original notes");
    assert.equal(room.rows[0].value.role, "owner");
    await assert.rejects(
      db.query("select public.join_room('abcdefgh', null)"),
      /incorrect/,
    );
    await db.query("select public.append_room_update($1,'abcdefgh','AAA=')", [
      crypto.randomUUID(),
    ]);
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      1,
    );
    const invite = await db.query<{ value: { id: string } }>(
      "select public.create_room_invite('abcdefgh','member@example.com') as value",
    );
    assert.equal(typeof invite.rows[0].value.id, "string");
  } finally {
    await db.close();
  }
});
