import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { compare } from "../../scripts/compare-restore.mjs";
import { start, owner } from "../../scripts/live-fixture.mjs";

test("private restore inventory detects orphaned, modified and missing object data and room drift", async () => {
  const app = await start();
  try {
    const room = await app.share();
    const a = app.tab(owner, room);
    await a.saved();
    a.type("Before");
    await a.saved();
    const key = "00000000-0000-0000-0000-000000000000-file.txt";
    const sql = readFileSync(
      new URL("../../supabase/restore-inventory.sql", import.meta.url),
      "utf8",
    );
    await app.db.exec(`create schema storage;
      create table storage.buckets(id text, public boolean);
      insert into storage.buckets values('syncroom-v2-files',false);
      create table storage.objects(bucket_id text,name text,metadata jsonb);`);
    const root = mkdtempSync(join(tmpdir(), "syncroom-check-"));
    const dirs = ["original", "reloaded"].map((d) => join(root, d));
    for (const id of [room, "000000000000"]) {
      await app.db.query(
        "insert into storage.objects values('syncroom-v2-files',$1,'{\"size\":3}')",
        [id + "/" + key],
      );
      for (const d of dirs) {
        mkdirSync(join(d, "objects", id), { recursive: true });
        writeFileSync(join(d, "objects", id, key), "abc");
      }
    }
    async function inventory(d, db) {
      const { rows } = await db.query(sql);
      writeFileSync(
        join(d, "inventory.jsonl"),
        rows.map((r) => r.entry).join("\n"),
      );
    }
    a.close();
    await inventory(dirs[0], app.db);
    const restored = new PGlite({
      loadDataDir: await app.db.dumpDataDir(),
      extensions: { pgcrypto },
    });
    try {
      await inventory(dirs[1], restored);
    } finally {
      await restored.close();
    }
    const result = await compare(...dirs);
    assert.equal(result.rooms, 1);
    assert.equal(result.orphaned, 1);
    assert.equal(result.objects, 2);
    const path = join(dirs[1], "objects", room, key);
    writeFileSync(path, "xyz");
    await assert.rejects(compare(...dirs), /mismatch/);
    writeFileSync(path, "");
    await assert.rejects(compare(...dirs), /Missing bytes/);
    writeFileSync(path, "abc");
    const writer = app.tab(owner, room);
    await writer.shows("Before");
    writer.type("After");
    await writer.saved();
    await inventory(dirs[0], app.db);
    await assert.rejects(compare(...dirs), /mismatch/);
  } finally {
    await app.stop();
  }
});
