import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { createGzip, createGunzip } from "node:zlib";
import * as Y from "yjs";

async function digest(file) {
  const hash = createHash("sha256");
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest("hex");
}

function check(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (
      db.prepare("pragma integrity_check").get().integrity_check !== "ok" ||
      db.prepare("pragma foreign_key_check").get()
    )
      throw Error("Integrity failure");
    let rooms = 0,
      updates = 0;
    const history = db.prepare(
      "SELECT payload FROM updates WHERE roomId=? ORDER BY id",
    );
    for (const { id, state } of db
      .prepare("select id,state from rooms")
      .iterate()) {
      rooms++;
      const snapshot = new Y.Doc(),
        replay = new Y.Doc();
      Y.applyUpdate(snapshot, state);
      let count = 0;
      for (const { payload } of history.iterate(id)) {
        Y.applyUpdate(replay, payload);
        count++;
      }
      // Creation stores only seed(). The first edit appends the baseline.
      // Reconstruct it with the original Yjs client ID so even an edited
      // document that looks blank has to pass the same binary replay check.
      if (!count) {
        const clocks = Y.decodeStateVector(Y.encodeStateVector(snapshot));
        const [client] = clocks.keys();
        if (clocks.size !== 1 || clocks.get(client) !== 1)
          throw Error("Incomplete history");
        replay.clientID = client;
        replay
          .getXmlFragment("content")
          .insert(0, [new Y.XmlElement("paragraph")]);
      }
      if (
        snapshot.store.pendingStructs ||
        snapshot.store.pendingDs ||
        !Buffer.from(Y.encodeStateAsUpdate(replay)).equals(
          Y.encodeStateAsUpdate(snapshot),
        )
      )
        throw Error("Incomplete history");
      updates += count;
    }
    return { rooms, updates };
  } finally {
    db.close();
  }
}

/** Snapshot WAL and main file together. The destination must be a fresh private directory. */
export async function checkpoint(source, directory) {
  if (!statSync(source).isFile()) throw Error("Expected SQLite file");
  mkdirSync(directory, { mode: 0o700 });
  const snapshot = join(directory, "snapshot.sqlite"),
    archive = snapshot + ".gz",
    restored = join(directory, "rehearsal.sqlite");
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, snapshot);
  } finally {
    db.close();
  }
  await pipeline(
    createReadStream(snapshot),
    createGzip(),
    createWriteStream(archive, { flags: "wx", mode: 0o600 }),
  );
  await pipeline(
    createReadStream(archive),
    createGunzip(),
    createWriteStream(restored, { flags: "wx", mode: 0o600 }),
  );
  if ((await digest(restored)) !== (await digest(snapshot)))
    throw Error("Archive mismatch");
  const stats = check(restored);
  // Build a *separate* candidate with one exact Yjs baseline per room. The
  // snapshot, compressed backup and restored history always remain intact.
  const candidate = join(directory, "compact.sqlite");
  const sourceCopy = new DatabaseSync(restored, { readOnly: true });
  try {
    await backup(sourceCopy, candidate);
  } finally {
    sourceCopy.close();
  }
  const compact = new DatabaseSync(candidate);
  try {
    compact.function("updateDigest", (bytes) =>
      createHash("sha256")
        .update(Buffer.from(bytes).toString("base64"))
        .digest("hex"),
    );
    compact.exec(`
      pragma foreign_keys=on;
      begin immediate;
      delete from updates;
      insert into updates(roomId,userId,createdAt,digest,payload)
        select id,null,updatedAt,updateDigest(state),state from rooms;
      commit;
      vacuum;
    `);
  } finally {
    compact.close();
  }
  const after = check(candidate);
  if (after.rooms !== stats.rooms || after.updates !== stats.rooms)
    throw Error("Checkpoint mismatch");
  return {
    ...stats,
    compactedUpdates: after.updates,
    sha256: await digest(archive),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [, , source, directory] = process.argv;
  if (!source || !directory)
    throw Error(
      "Usage: node scripts/sqlite-checkpoint.mjs SOURCE NEW_DIRECTORY",
    );
  try {
    console.log(await checkpoint(source, directory));
  } catch {
    console.error(
      "Checkpoint failed. Keep the source and any partial files private. Check paths, free space and history integrity.",
    );
    process.exitCode = 1;
  }
}
