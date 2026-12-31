import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import * as Y from "yjs";
import { type Author, correctComments, savedComments } from "./comments";
import { digest, field, type Input, newToken, RequestError } from "./auth";
import { packed, unpacked } from "./packed";

const summary =
  "SELECT id,title,role,updatedAt FROM rooms JOIN members ON roomId=id WHERE userId=? AND role!='removed'";

export function seed() {
  const doc = new Y.Doc();
  doc.getXmlFragment("content").insert(0, [new Y.XmlElement("paragraph")]);
  return Y.encodeStateAsUpdate(doc);
}

/** Refuse anything but a list of blocks and its comments. */
function checkShape(doc: Y.Doc, roots: string[]) {
  if ([...doc.share.keys()].some((key) => !roots.includes(key))) throw Error();
  if (
    doc
      .getXmlFragment("content")
      .toArray()
      .some((node) => !(node instanceof Y.XmlElement))
  )
    throw Error();
}

export const documentLimit = 8_000_000;

/** The first state of a room: an uploaded document or one empty line. */
export function firstState(input: Input): Uint8Array {
  if (input.state === undefined) return seed();
  const bytes = unpacked(input, "state", 12_000_000);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes);
    // Comments carry their author, so an upload cannot bring its own.
    checkShape(doc, ["content"]);
    if (doc.store.pendingStructs || doc.store.pendingDs) throw Error();
    if (!doc.getXmlFragment("content").length) throw Error();
    const state = Y.encodeStateAsUpdate(doc);
    if (state.byteLength > documentLimit)
      throw new RequestError("Document exceeds the 8 MB storage limit.", 413);
    return state;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError("Invalid document.");
  } finally {
    doc.destroy();
  }
}

// Append an immutable baseline or batch alongside the materialized state.
// A retry after a lost response cannot append the same bytes twice.
function append(db: DatabaseSync, id: string, user: string, bytes: Uint8Array) {
  db.prepare(
    "INSERT OR IGNORE INTO updates(roomId,userId,createdAt,digest,payload) VALUES(?,?,?,?,?)",
  ).run(
    id,
    user,
    new Date().toISOString(),
    digest(Buffer.from(bytes).toString("base64")),
    bytes,
  );
}

function decode(input: Input, key: "vector", limit: number) {
  const encoded = field(input, key, limit);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== input[key])
    throw new RequestError("Invalid " + key + " encoding.");
  return bytes;
}

export function mergeDocument(state: Uint8Array, input: Input, author: Author) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  let delta: Uint8Array;
  let incoming: Uint8Array | null =
    input.update !== undefined ? unpacked(input, "update", 12_000_000) : null;
  try {
    if (incoming) {
      const before = savedComments(doc);
      Y.applyUpdate(doc, incoming);
      checkShape(doc, ["content", "comments"]);
      const received = Y.encodeStateVector(doc);
      // Save the correction with the update, so replaying the log agrees.
      if (correctComments(doc, before, incoming, author))
        incoming = Y.mergeUpdates([
          incoming,
          Y.encodeStateAsUpdate(doc, received),
        ]);
    }
    const vector =
      input.vector !== undefined ? decode(input, "vector", 1000000) : undefined;
    delta = Y.encodeStateAsUpdate(doc, vector);
  } catch {
    throw new RequestError("Invalid document update or state vector.");
  }
  if (incoming) {
    const merged = Y.encodeStateAsUpdate(doc);
    if (merged.byteLength > documentLimit)
      throw new RequestError("Document exceeds the 8 MB storage limit.", 413);

    return { merged, incoming, delta };
  }
  return { merged: null, incoming, delta };
}
function synchronize(
  db: DatabaseSync,
  input: Input,
  id: string,
  user: string,
  role: string,
  record: (action: string) => void,
) {
  if (input.update && role === "viewer")
    throw new RequestError("You have view-only access.", 403);
  const clientId = field(input, "clientId");
  const cursor = JSON.stringify(input.cursor ?? null);
  if (cursor.length > 4096) throw new RequestError("Cursor too large.");
  // The log only grows, so its last row tells whether this tab is up to date.
  const latest = () =>
    Number(
      db.prepare("SELECT max(id) AS id FROM updates WHERE roomId=?").get(id)
        ?.id ?? 0,
    );
  let version = latest();
  const current = input.update === undefined && input.known === version;
  const state = current
    ? undefined
    : (db.prepare("SELECT state FROM rooms WHERE id=?").get(id)
        ?.state as Uint8Array);
  const { merged, incoming, delta } = state
    ? mergeDocument(state, input, {
        id: user,
        name: String(
          db.prepare("SELECT name FROM users WHERE id=?").get(user)?.name,
        ),
        owner: role === "owner",
      })
    : {};
  if (state && merged && incoming) {
    if (!Buffer.from(state).equals(merged)) {
      if (!db.prepare("SELECT 1 FROM updates WHERE roomId=? LIMIT 1").get(id))
        append(db, id, user, state);
      append(db, id, user, incoming);
      db.prepare("UPDATE rooms SET state=?,updatedAt=? WHERE id=?").run(
        merged,
        new Date().toISOString(),
        id,
      );
      version = latest();
      const recent = db
        .prepare(
          "SELECT 1 FROM activity WHERE roomId=? AND userId=? AND action='edited the document' AND created_at>? ORDER BY id DESC LIMIT 1",
        )
        .get(id, user, new Date(Date.now() - 60000).toISOString());
      if (!recent) record("edited the document");
    }
  }
  db.prepare("DELETE FROM presence WHERE seen<?").run(Date.now() - 12000);
  db.prepare("INSERT OR REPLACE INTO presence VALUES(?,?,?,?,?)").run(
    id,
    user,
    clientId,
    cursor,
    Date.now(),
  );
  const peers = db
    .prepare(
      "SELECT id,name,clientId,cursor FROM presence JOIN users ON id=userId WHERE roomId=? AND NOT(userId=? AND clientId=?)",
    )
    .all(id, user, clientId)
    .map((row) => ({ ...row, cursor: JSON.parse(String(row.cursor)) }));
  return {
    role,
    peers,
    version,
    ...(state && delta
      ? {
          capacity: (merged ?? state).byteLength / documentLimit,
          ...packed("update", delta),
        }
      : {}),
  };
}

export function roomAction(
  db: DatabaseSync,
  input: Input,
  user: string,
  hash: string | null,
  first?: Uint8Array,
) {
  const { action } = input;
  if (action === "list")
    return {
      rooms: db.prepare(summary + " ORDER BY updatedAt DESC").all(user),
    };
  let id: string;
  const now = new Date().toISOString();
  const record = (message: string) => {
    db.prepare(
      "INSERT INTO activity(roomId,userId,action,created_at) VALUES(?,?,?,?)",
    ).run(id, user, message, now);
  };
  if (action === "create") {
    id = randomBytes(6).toString("hex");
    db.prepare("INSERT INTO rooms VALUES(?,?,?,?,?)").run(
      id,
      field(input, "title"),
      hash,
      now,
      first ?? seed(),
    );
    db.prepare("INSERT INTO members VALUES(?,?,'owner')").run(id, user);
    record("created the document");
  } else if (action === "join") {
    let role = "editor";
    let key: string | undefined;
    if (input.token) {
      key = digest(field(input, "token"));
      const invite = db
        .prepare("SELECT roomId,role FROM invites WHERE digest=? AND expires>?")
        .get(key, Date.now());
      if (!invite)
        throw new RequestError(
          "This invitation has expired or already been used.",
          403,
        );
      id = String(invite.roomId);
      role = String(invite.role);
    } else {
      id = field(input, "roomId").toLowerCase();
      if (
        !hash ||
        !db.prepare("SELECT 1 FROM rooms WHERE id=? AND hash=?").get(id, hash)
      )
        throw new RequestError("Invalid room code or password.", 403);
    }
    const existing = db
      .prepare("SELECT role FROM members WHERE roomId=? AND userId=?")
      .get(id, user);
    if (existing?.role === "removed" && !key)
      throw new RequestError("Ask the owner for a new invitation.", 403);
    if (key) db.prepare("DELETE FROM invites WHERE digest=?").run(key);
    if (
      !existing ||
      existing.role === "removed" ||
      (key && existing.role === "viewer" && role === "editor")
    ) {
      db.prepare("INSERT OR REPLACE INTO members VALUES(?,?,?)").run(
        id,
        user,
        role,
      );
      record("joined as " + role);
    }
  } else id = field(input, "roomId").toLowerCase();

  const read = () => db.prepare(summary + " AND id=?").get(user, id);
  const membership = read();
  if (!membership)
    throw new RequestError("Document unavailable or access revoked.", 403);
  const role = String(membership.role);
  if (action === "sync") return synchronize(db, input, id, user, role, record);
  if (
    ["versions", "saveVersion", "previewVersion", "restoreVersion"].includes(
      String(action),
    )
  ) {
    if (role !== "editor" && role !== "owner")
      throw new RequestError("Edit access required.", 403);
    if (action === "versions")
      return {
        versions: db
          .prepare(
            "SELECT v.id,v.name,v.title,u.name AS author,v.createdAt FROM versions v JOIN users u ON u.id=v.userId WHERE v.roomId=? ORDER BY v.rowid DESC",
          )
          .all(id),
      };
    const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
    const versionId = field(input, "versionId").toLowerCase();
    if (!uuid.test(versionId)) throw new RequestError("Invalid version ID.");
    const version = db
      .prepare("SELECT * FROM versions WHERE roomId=? AND id=?")
      .get(id, versionId);
    if (action === "saveVersion") {
      const name = field(input, "name", 80);
      if (version) {
        if (version.userId !== user || version.name !== name)
          throw new RequestError("Version ID already used.", 409);
        return { ok: true };
      }
      if (
        db
          .prepare("SELECT 1 FROM versions WHERE roomId=? LIMIT 1 OFFSET 49")
          .get(id)
      )
        throw new RequestError("Version limit reached (50).", 409);
      db.prepare(
        "INSERT INTO versions(roomId,id,userId,name,title,createdAt,state) SELECT id,?,?,?,title,?,state FROM rooms WHERE id=?",
      ).run(versionId, user, name, now, id);
      record("saved a version");
      return { ok: true };
    }
    if (!version) throw new RequestError("Version unavailable.", 404);
    const state = version.state as Uint8Array;
    if (action === "previewVersion") return packed("state", state);
    const requestId = field(input, "requestId").toLowerCase();
    if (!uuid.test(requestId))
      throw new RequestError("Invalid restore request.");
    const source = id;
    const prior = db
      .prepare(
        "SELECT copyId FROM versionRestores WHERE roomId=? AND versionId=? AND userId=? AND requestId=?",
      )
      .get(source, versionId, user, requestId);
    if (prior) return { roomId: prior.copyId };
    // A separate room isolates the restored state from concurrent and offline writers.
    id = randomBytes(6).toString("hex");
    const title = Array.from("Copy of " + version.title)
      .slice(0, 120)
      .join("");
    db.prepare("INSERT INTO rooms VALUES(?,?,NULL,?,?)").run(
      id,
      title,
      now,
      state,
    );
    db.prepare("INSERT INTO members VALUES(?,?,'owner')").run(id, user);
    append(db, id, user, state);
    db.prepare(
      "INSERT INTO pictures SELECT ?,key,data FROM pictures WHERE roomId=?",
    ).run(id, source);
    db.prepare("INSERT INTO versionRestores VALUES(?,?,?,?,?)").run(
      source,
      versionId,
      user,
      requestId,
      id,
    );
    record("restored a private copy");
    return { roomId: id };
  }
  if (action === "leave") {
    if (role === "owner") throw new RequestError("The owner cannot leave.");
    db.prepare(
      "UPDATE members SET role='removed' WHERE roomId=? AND userId=?",
    ).run(id, user);
    db.prepare("DELETE FROM presence WHERE roomId=? AND userId=?").run(
      id,
      user,
    );
    record("left the document");
    return {};
  }
  if (!["create", "join", "room"].includes(String(action))) {
    if (role !== "owner")
      throw new RequestError("Only the owner can do this.", 403);
    if (action === "delete") {
      db.prepare("DELETE FROM rooms WHERE id=?").run(id);
      return {};
    }
    if (action === "rename") {
      db.prepare("UPDATE rooms SET title=?, updatedAt=? WHERE id=?").run(
        field(input, "title"),
        now,
        id,
      );
      record("renamed the document");
    } else if (action === "invite" || action === "access") {
      const next = field(input, "role");
      if (
        next !== "viewer" &&
        next !== "editor" &&
        !(action === "access" && next === "remove")
      )
        throw new RequestError("Invalid role.");
      if (action === "invite") {
        const token = newToken();
        db.prepare("DELETE FROM invites WHERE expires<=?").run(Date.now());
        db.prepare("INSERT INTO invites VALUES(?,?,?,?)").run(
          digest(token),
          id,
          next,
          Date.now() + 86400000,
        );
        record("created a " + next + " invitation");
        return { token };
      }
      const target = field(input, "userId");
      const changed = db
        .prepare(
          "UPDATE members SET role=? WHERE roomId=? AND userId=? AND role NOT IN ('owner','removed')",
        )
        .run(next === "remove" ? "removed" : next, id, target);
      if (!changed.changes) throw new RequestError("Member unavailable.");
      if (next !== "editor")
        db.prepare("DELETE FROM invites WHERE roomId=?").run(id);
      db.prepare("DELETE FROM presence WHERE roomId=? AND userId=?").run(
        id,
        target,
      );
      record(
        next === "remove"
          ? "removed a member"
          : "changed a member’s role to " + next,
      );
    } else throw new RequestError("Unknown action.");
  }
  const members = db
    .prepare(
      "SELECT id,name,email,role FROM members JOIN users ON userId=id WHERE roomId=? AND role!='removed' ORDER BY role='owner' DESC,name",
    )
    .all(id);
  const changelog = db
    .prepare(
      "SELECT CAST(activity.id AS TEXT) AS id,name,action,created_at FROM activity JOIN users ON users.id=userId WHERE roomId=? ORDER BY activity.id DESC LIMIT 50",
    )
    .all(id);
  return { room: { ...read(), members, changelog } };
}
