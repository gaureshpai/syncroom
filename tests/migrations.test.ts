import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { database, identity, member, owner } from "./database";

test("reviewed migrations upgrade the original schema and can be reapplied", async () => {
  const db = await database(
    await readFile("tests/fixtures/schema-before-audit.sql", "utf8"),
  );
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh','Original notes','password123')",
    );
    const historical = await db.query<{ value: { token: string } }>(
      "select public.create_room_invite('abcdefgh','member@example.com') as value",
    );
    await identity(db, member);
    await db.query("select public.accept_room_invite($1)", [
      historical.rows[0].value.token,
    ]);
    await identity(db, owner);
    const files = (await readdir("supabase/migrations"))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    for (let pass = 0; pass < 2; pass++)
      for (const file of files)
        await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
    const legacy = await db.query<{ accepted_by: string | null }>(
      "select accepted_by from public.room_invites where accepted_at is not null",
    );
    assert.equal(legacy.rows[0].accepted_by, null);
    await identity(db, member);
    await assert.rejects(
      db.query("select public.accept_room_invite($1)", [
        historical.rows[0].value.token,
      ]),
      /invalid/,
    );
    await identity(db, owner);
    const room = await db.query<{ value: { title: string; role: string } }>(
      "select public.get_room_snapshot('abcdefgh') as value",
    );
    assert.equal(room.rows[0].value.title, "Original notes");
    assert.equal(room.rows[0].value.role, "owner");
    await assert.rejects(
      db.query("select public.join_room('abcdefgh', null)"),
      /incorrect/,
    );
    await db.exec("set role service_role");
    assert.equal(
      (
        await db.query<{ ready: boolean }>(
          "select public.check_room_append('abcdefgh',$1) as ready",
          [owner],
        )
      ).rows[0].ready,
      true,
    );
    await db.query(
      "select public.append_room_update($1,'abcdefgh','AAA=',$2)",
      [crypto.randomUUID(), owner],
    );

    await db.exec("reset role");
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      1,
    );
    const invite = await db.query<{ value: { id: string } }>(
      "select public.create_room_invite('abcdefgh','member@example.com') as value",
    );
    assert.equal(typeof invite.rows[0].value.id, "string");
    const retryInvite = await db.query<{ value: { token: string } }>(
      "select public.create_room_invite('abcdefgh','member@example.com') as value",
    );
    await identity(db, member);
    for (let attempt = 0; attempt < 2; attempt++)
      await db.query("select public.accept_room_invite($1)", [
        retryInvite.rows[0].value.token,
      ]);
  } finally {
    await db.close();
  }
});

test("trusted appends reject browser writes and bind retries to verified member data", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh','Notes','password123')",
    );
    await db.query(
      "select public.create_room('ijklmnop','Other notes','password123')",
    );
    await identity(db, member);
    await db.query("select public.join_room('abcdefgh','password123')");
    await identity(db, owner);
    const id = crypto.randomUUID();
    await db.exec("set role authenticated");
    await assert.rejects(
      db.query("select public.append_room_update($1,'abcdefgh','AAA=',$2)", [
        id,
        owner,
      ]),
      /permission denied/,
    );
    await assert.rejects(
      db.query(
        "insert into public.yjs_updates(id,room,user_id,state) values($1,'abcdefgh',$2,'AAA=')",
        [id, owner],
      ),
      /permission denied/,
    );
    await assert.rejects(
      db.query("select public.append_room_update($1,'abcdefgh','AAA=')", [id]),
      /does not exist/,
    );
    await db.exec("reset role; set role anon");
    await assert.rejects(
      db.query("select public.append_room_update($1,'abcdefgh','AAA=',$2)", [
        id,
        owner,
      ]),
      /permission denied/,
    );
    await db.exec("reset role; set role service_role");
    const append = (
      updateId: string,
      room: string,
      state: string,
      user: string,
    ) =>
      db.query("select public.append_room_update($1,$2,$3,$4)", [
        updateId,
        room,
        state,
        user,
      ]);
    await assert.rejects(
      append(id, "abcdefgh", "AAA=", "33333333-3333-4333-8333-333333333333"),
      { code: "42501", message: /not a member/ },
    );
    await assert.rejects(append(id, "abcdefgh", "AAA=", crypto.randomUUID()), {
      code: "42501",
      message: /not a member/,
    });
    for (const invalid of ["", "%%%", "AAA=\n", "AAB=", "A".repeat(2097156)])
      await assert.rejects(
        append(id, "abcdefgh", invalid, owner),
        /canonical base64/,
      );
    await append(id, "abcdefgh", "AAA=", owner);
    await append(id, "abcdefgh", "AAA=", owner);
    await assert.rejects(append(id, "abcdefgh", "AAA=", member), {
      code: "PT409",
      message: /different data/,
    });
    await assert.rejects(append(id, "abcdefgh", "AQE=", owner), {
      code: "PT409",
      message: /different data/,
    });
    await assert.rejects(append(id, "ijklmnop", "AAA=", owner), {
      code: "PT409",
      message: /different data/,
    });
    await db.exec("reset role");
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      1,
    );
    const old = await db.query<{ old: string | null }>(
      "select to_regprocedure('public.append_room_update(uuid,text,text)')::text as old",
    );
    assert.equal(old.rows[0].old, null);
  } finally {
    await db.close();
  }
});

test("append readiness is member-only, read-only and detects missing trusted append capability", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh','Notes','password123')",
    );
    for (const role of ["authenticated", "anon"]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(
        db.query("select public.check_room_append('abcdefgh',$1)", [owner]),
        /permission denied/,
      );
      await db.exec("reset role");
    }
    const ready = async (user = owner, room = "abcdefgh") => {
      await db.exec("set role service_role");
      try {
        return (
          await db.query<{ ready: boolean }>(
            "select public.check_room_append($1,$2) as ready",
            [room, user],
          )
        ).rows[0].ready;
      } finally {
        await db.exec("reset role");
      }
    };
    assert.equal(await ready(), true);
    await assert.rejects(ready("33333333-3333-4333-8333-333333333333"), {
      code: "42501",
    });
    await assert.rejects(ready(crypto.randomUUID()), { code: "42501" });
    await assert.rejects(ready(owner, "ijklmnop"), { code: "42501" });
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      0,
    );
    await db.exec(
      "revoke execute on function public.append_room_update(uuid,text,text,uuid) from service_role",
    );
    assert.equal(await ready(), false);
    await db.exec(
      "grant execute on function public.append_room_update(uuid,text,text,uuid) to service_role",
    );
    assert.equal(await ready(), true);
    await db.exec(
      "drop function public.append_room_update(uuid,text,text,uuid)",
    );
    assert.equal(await ready(), false);
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});
