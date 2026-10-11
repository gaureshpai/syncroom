import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

export const owner = "11111111-1111-4111-8111-111111111111";
export const member = "22222222-2222-4222-8222-222222222222";
export const outsider = "33333333-3333-4333-8333-333333333333";
export async function database(schema?: string) {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth;
    create schema realtime;
    create table realtime.messages (extension text);
    alter table realtime.messages enable row level security;
    create function realtime.topic() returns text language sql stable as
      $$ select current_setting('realtime.topic', true) $$;
    grant usage on schema realtime to authenticated;
    grant select, insert on realtime.messages to authenticated;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    insert into auth.users values
      ('${owner}', 'owner@example.com'), ('${member}', 'member@example.com'),
      ('${outsider}', 'outsider@example.com');
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
  `);
  await db.exec(schema ?? (await readFile("supabase/schema.sql", "utf8")));
  return db;
}
export async function identity(db: PGlite, user: string) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [
    user,
  ]);
}
