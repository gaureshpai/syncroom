import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

async function inspect(dir) {
  const hash = createHash("sha256");
  const rooms = new Set(),
    attachments = [];
  let rows = 0,
    orphaned = 0,
    bucket = false;
  let expected;
  if (!lstatSync(join(dir, "inventory.jsonl")).isFile())
    throw Error("Missing inventory");
  const input = createInterface({
    input: createReadStream(join(dir, "inventory.jsonl")),
    crlfDelay: Infinity,
  });
  for await (const line of input) {
    const row = JSON.parse(line);
    if (
      !Array.isArray(row) ||
      row.length !== 3 ||
      row.some((x) => typeof x !== "string" || !x)
    )
      throw Error("Invalid inventory");
    const [type, key, value] = row;
    if (type === "total") {
      if (expected !== undefined || key !== "rows")
        throw Error("Duplicate totals");
      expected = Number(value);
      continue;
    }
    if (type === "bucket")
      bucket = key === "syncroom-v2-files" && value === "private";
    if (type === "room") rooms.add(key);
    if (type === "object") attachments.push([key, value]);
    hash.update(JSON.stringify(row) + "\n");
    rows++;
  }
  if (!bucket || rows !== expected)
    throw Error("Missing private bucket or incomplete inventory");
  for (const [key, size] of attachments) {
    if (!/^[a-f0-9]{12}\/[a-f0-9-]{36}-[a-zA-Z0-9_.-]{1,100}$/.test(key))
      throw Error("Unexpected object key");
    const [room] = key.split("/");
    const path = join(dir, "objects", key);
    for (const part of [join(dir, "objects"), join(dir, "objects", room), path])
      if (lstatSync(part).isSymbolicLink()) throw Error("Unexpected link");
    const stat = lstatSync(path);
    if (!stat.isFile() || String(stat.size) !== size)
      throw Error("Missing bytes");
    const bytes = createHash("sha256");
    for await (const block of createReadStream(path)) bytes.update(block);
    hash.update(bytes.digest());
    if (!rooms.has(room)) orphaned++;
  }
  return {
    rows,
    rooms: rooms.size,
    objects: attachments.length,
    orphaned,
    sha256: hash.digest("hex"),
  };
}

/** Compare two independent read-only exports without printing private fields. */
export async function compare(source, restore) {
  if (realpathSync(source) === realpathSync(restore))
    throw Error("Use an independent restore");
  const a = await inspect(source),
    b = await inspect(restore);
  if (a.sha256 !== b.sha256) throw Error("Restore mismatch");
  return a;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    console.log(await compare(process.argv[2], process.argv[3]));
  } catch {
    console.error(
      "Restore verification failed. Stop and inspect private inventories and object copies.",
    );
    process.exitCode = 1;
  }
}
