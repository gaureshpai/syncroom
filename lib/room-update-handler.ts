import * as Y from "yjs";

const MAX_STATE_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_STATE_BYTES + 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
function reply(error: string, status: number) {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
async function payload(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError("Invalid update", 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new HttpError("Update is too large", 413);
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let row: unknown;
  try {
    row = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError("Invalid update", 400);
  }
  if (!row || typeof row !== "object" || Array.isArray(row))
    throw new HttpError("Invalid update", 400);
  const value = row as Record<string, unknown>;
  if (
    Object.keys(value).some((key) => key !== "id" && key !== "state") ||
    typeof value.id !== "string" ||
    !UUID.test(value.id) ||
    typeof value.state !== "string"
  )
    throw new HttpError("Invalid update", 400);
  if (value.state.length > MAX_STATE_BYTES)
    throw new HttpError("Update is too large", 413);
  try {
    const binary = atob(value.state);
    if (btoa(binary) !== value.state) throw new Error("Noncanonical base64");
    const update = Uint8Array.from(binary, (character) =>
      character.charCodeAt(0),
    );
    let strictDecoder: Y.UpdateDecoderV1 | undefined;
    class StrictDecoder extends Y.UpdateDecoderV1 {
      constructor(decoder: ConstructorParameters<typeof Y.UpdateDecoderV1>[0]) {
        super(decoder);
        strictDecoder = this;
      }
    }
    const decoded = Y.decodeUpdateV2(update, StrictDecoder);
    const consumed = strictDecoder?.restDecoder.pos;
    if (
      consumed !== update.length ||
      (!decoded.structs.length && !decoded.ds.clients.size)
    )
      throw new Error("Invalid update framing");
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, update);
    } finally {
      doc.destroy();
    }
  } catch {
    throw new HttpError("Invalid Yjs update", 400);
  }
  return { id: value.id, state: value.state };
}

type Dependencies = { url?: string; serviceKey?: string; fetch: typeof fetch };
async function authenticatedUser(
  deps: Dependencies,
  request: Request,
  roomId: string,
) {
  if (!deps.url || !deps.serviceKey)
    throw new HttpError("Update persistence is not configured", 503);
  if (!/^[a-z0-9]{8}$/.test(roomId))
    throw new HttpError("Invalid room code", 400);
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token || token.length > 16384)
    throw new HttpError("You must be signed in", 401);
  const auth = await deps.fetch(new URL("/auth/v1/user", deps.url), {
    headers: { apikey: deps.serviceKey, Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (auth.status === 401 || auth.status === 403)
    throw new HttpError("Your session has expired", 401);
  if (!auth.ok) throw new HttpError("Authentication is unavailable", 502);
  const user = (await auth.json()) as { id?: unknown };
  if (typeof user.id !== "string" || !UUID.test(user.id))
    throw new HttpError("Your session has expired", 401);
  return user;
}
export function createRoomUpdateHandler(deps: Dependencies) {
  return async (request: Request, roomId: string) => {
    if (!deps.url || !deps.serviceKey)
      return reply("Update persistence is not configured", 503);
    try {
      const user = await authenticatedUser(deps, request, roomId);
      // Authenticate before decoding attacker-controlled binary updates.
      const update = await payload(request);
      const appended = await deps.fetch(
        new URL("/rest/v1/rpc/append_room_update", deps.url),
        {
          method: "POST",
          headers: {
            apikey: deps.serviceKey,
            Authorization: `Bearer ${deps.serviceKey}`,
            "Content-Type": "application/json",
          },
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            p_id: update.id,
            p_room: roomId,
            p_state: update.state,
            p_user_id: user.id,
          }),
        },
      );
      if (appended.status === 401 || appended.status === 403)
        throw new HttpError("Could not save an update for this room", 403);
      if (appended.status === 409)
        throw new HttpError(
          "Update identity conflicts with an existing update",
          409,
        );
      if (!appended.ok)
        throw new HttpError("Update persistence is unavailable", 502);
      return Response.json(
        { saved: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      return error instanceof HttpError
        ? reply(error.message, error.status)
        : reply("Update persistence is unavailable", 502);
    }
  };
}

/** Checks the deployed write contract without creating or modifying document updates. */
export function createRoomUpdateReadinessHandler(deps: Dependencies) {
  return async (request: Request, roomId: string) => {
    if (!deps.url || !deps.serviceKey)
      return reply("Update persistence is not configured", 503);
    try {
      const user = await authenticatedUser(deps, request, roomId);
      const readiness = await deps.fetch(
        new URL("/rest/v1/rpc/check_room_append", deps.url),
        {
          method: "POST",
          headers: {
            apikey: deps.serviceKey,
            Authorization: `Bearer ${deps.serviceKey}`,
            "Content-Type": "application/json",
          },
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({ p_room: roomId, p_user_id: user.id }),
        },
      );
      if (readiness.status === 401 || readiness.status === 403)
        throw new HttpError("Could not access this room", 403);
      if (!readiness.ok || (await readiness.json()) !== true)
        throw new HttpError("Update persistence is not ready", 503);
      return Response.json(
        { ready: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      return error instanceof HttpError
        ? reply(error.message, error.status === 502 ? 503 : error.status)
        : reply("Update persistence is not ready", 503);
    }
  };
}
