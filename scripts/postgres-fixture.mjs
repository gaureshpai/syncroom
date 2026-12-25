import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const name = "syncroom-db-" + randomUUID();
const migration = readFileSync(
  new URL("../supabase/standalone-v2.sql", import.meta.url),
  "utf8",
);
const liveSync = readFileSync(
  new URL("../supabase/live-sync-v2.sql", import.meta.url),
  "utf8",
);

function docker(args, input = "") {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "docker",
      args,
      { windowsHide: true, timeout: 45000 },
      (err, stdout, stderr) =>
        err ? reject(new Error(stderr || err.message)) : resolve(stdout.trim()),
    );
    child.stdin.on("error", reject);
    child.stdin.end(input);
  });
}

function sql(text) {
  return docker(
    [
      "exec",
      "-i",
      name,
      "psql",
      "-XqAt",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    text,
  );
}

const owner = randomUUID(),
  editor = randomUUID(),
  guest = randomUUID(),
  other = randomUUID();
const bootstrap = `
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb);
insert into auth.users values
  ('${owner}','owner@example.org',now(),'{"name":"Owner"}'),
  ('${editor}','editor@example.org',now(),null),
  ('${guest}','guest@example.org',null,null),
  ('${other}','other@example.org',now(),null);
create table public.rooms(id text primary key);
insert into public.rooms values('legacy');
`;

function rpcQuery(actor, input, name = "syncroom_v2") {
  const args = JSON.stringify(input).replaceAll("'", "''");
  assert.ok([owner, editor, guest, other, null].includes(actor));
  return `public.${name}(${actor === null ? "null" : "'" + actor + "'"},'${args}'::jsonb)`;
}

export { editor, guest, liveSync, migration, other, owner, rpcQuery, sql };
export async function withDatabase(verify) {
  let started = false;
  try {
    await docker([
      "run",
      "--pull=never",
      "--network",
      "none",
      "--rm",
      "--name",
      name,
      "-d",
      "-e",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      "postgres:16",
    ]);
    started = true;
    const [info] = JSON.parse(await docker(["inspect", name]));
    assert.equal(info.HostConfig.NetworkMode, "none");
    assert.ok(info.Mounts.every((m) => m.Type === "volume"));
    assert.equal(Object.keys(info.HostConfig.PortBindings ?? {}).length, 0);
    for (let i = 0; ; i++) {
      try {
        await docker([
          "exec",
          name,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ]);
        break;
      } catch (error) {
        if (i >= 60) throw error;
        await wait(250);
      }
    }
    await sql(bootstrap + migration);
    await verify();
  } finally {
    if (started) await docker(["stop", name]);
  }
}
