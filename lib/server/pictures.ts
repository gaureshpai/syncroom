import { currentUser, RequestError } from "./auth";
import { database, transaction } from "./database";

function membership(token: string, roomId: string) {
  const user = currentUser(token);
  if (!user) throw new RequestError("Sign in again.", 401);
  const role = database()
    .prepare(
      "SELECT role FROM members WHERE roomId=? AND userId=? AND role!='removed'",
    )
    .get(roomId, user.id)?.role;
  if (!role) throw new RequestError("Access denied.", 403);
  return { user, role };
}

/** Pictures in documents on the SQLite backend, kept beside the document. */
export function readPicture(token: string, roomId: string, key: string) {
  membership(token, roomId);
  const row = database()
    .prepare("SELECT data FROM pictures WHERE roomId=? AND key=?")
    .get(roomId, key);
  if (!row) throw new RequestError("Picture not found.", 404);
  return row.data as Uint8Array<ArrayBuffer>;
}

export function savePicture(
  token: string,
  roomId: string,
  key: string,
  data: Uint8Array,
  expected: string | null,
) {
  transaction((db) => {
    const { user, role } = membership(token, roomId);
    if (expected !== null && expected !== user.id)
      throw new RequestError("Account changed. Reopen Syncroom.", 409);
    if (role === "viewer") throw new RequestError("View only.", 403);
    // Repeating an upload after a lost reply changes nothing.
    db.prepare("INSERT OR IGNORE INTO pictures VALUES(?,?,?)").run(
      roomId,
      key,
      data,
    );
  });
}
