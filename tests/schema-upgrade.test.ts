import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { database, identity, member, owner } from "./database";

const schema = readFileSync("supabase/schema.sql", "utf8");
const original = readFileSync("tests/fixtures/schema-before-audit.sql", "utf8");
const tables = [
  "rooms",
  "room_members",
  "yjs_documents",
  "room_changelog",
  "room_invites",
  "yjs_updates",
];

for (const stage of ["original", "007", "008"] as const) {
  test(`single schema upgrades ${stage}, preserves rows and supports reruns`, async () => {
    const db = await database(original);
    try {
      await identity(db, owner);
      await db.query(
        "select public.create_room('abcdefgh','Existing document','password123')",
      );
      await db.query(
        "insert into public.yjs_documents(room,state) values('abcdefgh','AAA=')",
      );
      const oldInvite = await db.query<{ value: { token: string } }>(
        "select public.create_room_invite('abcdefgh','member@example.com') as value",
      );
      await identity(db, member);
      await db.query("select public.accept_room_invite($1)", [
        oldInvite.rows[0].value.token,
      ]);
      await identity(db, owner);
      if (stage !== "original") {
        for (const file of (await readdir("supabase/migrations"))
          .filter((name) => name.endsWith(".sql"))
          .sort()) {
          if (stage === "007" && file.startsWith("008")) continue;
          await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
        }
        await db.query(
          "select public.append_room_update($1,'abcdefgh','AAA=',$2)",
          [randomUUID(), owner],
        );
      }
      const snapshot = async () => {
        const result: Record<string, unknown> = {};
        for (const table of tables) {
          if (stage === "original" && table === "yjs_updates") continue;
          result[table] = (
            await db.query(
              `select to_jsonb(t) - 'accepted_by' as row from public.${table} t order by to_jsonb(t)::text`,
            )
          ).rows;
        }
        return result;
      };
      const before = await snapshot();
      await db.exec(schema);
      assert.deepEqual(await snapshot(), before);
      assert.equal(
        (
          await db.query<{ accepted_by: string | null }>(
            "select accepted_by from public.room_invites where accepted_at is not null",
          )
        ).rows[0].accepted_by,
        null,
      );
      await identity(db, member);
      await assert.rejects(
        db.query("select public.accept_room_invite($1)", [
          oldInvite.rows[0].value.token,
        ]),
        /invalid/,
      );
      await identity(db, owner);
      const invitation = await db.query<{ value: { token: string } }>(
        "select public.create_room_invite('abcdefgh','member@example.com') as value",
      );
      await identity(db, member);
      await db.query("select public.accept_room_invite($1)", [
        invitation.rows[0].value.token,
      ]);
      const accepted = (
        await db.query("select * from public.room_invites order by id")
      ).rows;
      const events = (
        await db.query("select * from public.room_changelog order by id")
      ).rows;
      await db.exec(schema);
      await db.query("select public.accept_room_invite($1)", [
        invitation.rows[0].value.token,
      ]);
      assert.deepEqual(
        (await db.query("select * from public.room_invites order by id")).rows,
        accepted,
      );
      assert.deepEqual(
        (await db.query("select * from public.room_changelog order by id"))
          .rows,
        events,
      );
      assert.equal(
        (
          await db.query<{ allowed: boolean }>(
            "select has_column_privilege('authenticated','public.rooms','password_hash','SELECT') as allowed",
          )
        ).rows[0].allowed,
        false,
      );
      await db.exec("set role authenticated");
      await assert.rejects(
        db.query("select public.append_room_update($1,'abcdefgh','AAA=',$2)", [
          randomUUID(),
          member,
        ]),
        /permission denied/,
      );
      await db.exec("reset role; set role service_role");
      assert.equal(
        (
          await db.query<{ ready: boolean }>(
            "select public.check_room_append('abcdefgh',$1) as ready",
            [member],
          )
        ).rows[0].ready,
        true,
      );
      await db.query(
        "select public.append_room_update($1,'abcdefgh','AAA=',$2)",
        [randomUUID(), member],
      );
    } finally {
      await db.close();
    }
  });
}

test("single schema initializes an empty project and reruns", async () => {
  const db = await database("");
  try {
    await db.exec(schema);
    await db.exec(schema);
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh','Fresh document','password123')",
    );
    const invite = await db.query<{ value: { token: string } }>(
      "select public.create_room_invite('abcdefgh','member@example.com') as value",
    );
    await identity(db, member);
    for (let attempt = 0; attempt < 2; attempt++)
      await db.query("select public.accept_room_invite($1)", [
        invite.rows[0].value.token,
      ]);
    assert.equal(
      (
        await db.query(
          "select * from public.room_changelog where action='member_joined'",
        )
      ).rows.length,
      1,
    );
  } finally {
    await db.close();
  }
});

test("a late schema error rolls back earlier upgrade changes", async () => {
  const db = await database(original);
  try {
    // A dependency makes the old RPC retirement fail after the new column is added.
    await db.exec(`create function public.append_room_update(uuid,text,text) returns text language sql as $$ select 'legacy'::text $$;
      create view public.legacy_dependency as select public.append_room_update(null::uuid,'','') as value;`);
    const before = (
      await db.query(
        "select pg_get_functiondef('public.accept_room_invite(text)'::regprocedure) as body",
      )
    ).rows;
    await assert.rejects(db.exec(schema), /depend/);
    await db.exec("rollback");
    assert.equal(
      (
        await db.query(
          "select 1 from information_schema.columns where table_schema='public' and table_name='room_invites' and column_name='accepted_by'",
        )
      ).rows.length,
      0,
    );
    assert.deepEqual(
      (
        await db.query(
          "select pg_get_functiondef('public.accept_room_invite(text)'::regprocedure) as body",
        )
      ).rows,
      before,
    );
    assert.equal(
      (
        await db.query<{ name: string | null }>(
          "select to_regclass('public.yjs_updates')::text as name",
        )
      ).rows[0].name,
      null,
    );
  } finally {
    await db.close();
  }
});
