import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

let connection: DatabaseSync | undefined;

export function database() {
  if (connection) return connection;
  const path = resolve(
    /* turbopackIgnore: true */ process.env.SYNCROOM_DB ||
      ".data/syncroom.sqlite",
  );
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions(
      digest TEXT PRIMARY KEY, userId TEXT REFERENCES users, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rooms(
      id TEXT PRIMARY KEY, title TEXT NOT NULL, hash TEXT, updatedAt TEXT NOT NULL, state BLOB
    );
    CREATE TABLE IF NOT EXISTS updates(
      id INTEGER PRIMARY KEY, roomId TEXT REFERENCES rooms ON DELETE CASCADE,
      userId TEXT REFERENCES users, createdAt TEXT NOT NULL, digest TEXT NOT NULL,
      payload BLOB NOT NULL, UNIQUE(roomId,digest)
    );
    CREATE INDEX IF NOT EXISTS last_update ON updates(roomId,id);
    CREATE TABLE IF NOT EXISTS pictures(
      roomId TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
      key TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(roomId,key)
    );
    CREATE TABLE IF NOT EXISTS versions(
      roomId TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
      id TEXT NOT NULL, userId TEXT NOT NULL REFERENCES users,
      name TEXT NOT NULL, title TEXT NOT NULL, createdAt TEXT NOT NULL,
      state BLOB NOT NULL, PRIMARY KEY(roomId,id)
    );
    CREATE TABLE IF NOT EXISTS versionRestores(
      roomId TEXT NOT NULL, versionId TEXT NOT NULL, userId TEXT NOT NULL REFERENCES users,
      requestId TEXT NOT NULL, copyId TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
      PRIMARY KEY(roomId,versionId,userId,requestId),
      FOREIGN KEY(roomId,versionId) REFERENCES versions(roomId,id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS members(
      roomId TEXT REFERENCES rooms ON DELETE CASCADE, userId TEXT REFERENCES users,
      role TEXT CHECK(role IN ('owner','editor','viewer','removed')), PRIMARY KEY(roomId,userId)
    );
    CREATE TABLE IF NOT EXISTS invites(
      digest TEXT PRIMARY KEY, roomId TEXT REFERENCES rooms ON DELETE CASCADE,
      role TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity(
      id INTEGER PRIMARY KEY, roomId TEXT REFERENCES rooms ON DELETE CASCADE,
      userId TEXT REFERENCES users, action TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS recent_activity ON activity(roomId,id);
    CREATE TABLE IF NOT EXISTS presence(
      roomId TEXT, userId TEXT, clientId TEXT, cursor TEXT, seen INTEGER NOT NULL,
      PRIMARY KEY(roomId,userId,clientId),
      FOREIGN KEY(roomId,userId) REFERENCES members ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS last_seen ON presence(seen);
  `);
  connection = db;
  return db;
}

// Check membership and merge Yjs changes in one transaction across server workers.
export function transaction<T>(work: (db: DatabaseSync) => T) {
  const db = database();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work(db);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
