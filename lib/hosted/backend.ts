import { mailConfiguration, sendInvitation } from "./mail";
import { type NextRequest, NextResponse } from "next/server";
import { type Input, RequestError } from "../server/auth";
import { listenPass } from "./listen";
import { packed } from "../server/packed";
import { documentLimit, firstState, mergeDocument } from "../server/rooms";
import { copyPictures } from "./pictures";
import {
  HostedAuthError,
  hostedAuth,
  hostedSession,
  origin,
  settings,
} from "./auth";

// Vercel's buffered request and response limit is 4.5 MB. Leave room for
// framing, and for presence data on a fresh sync.
export const vercelBodyLimit = 4_400_000;
// Opening a document sends all of it at once, compressed and in base64.
const vercelDocumentLimit = 4_200_000;
/** How full a document is, from 0 to 1, by the limit it will reach first. */
function fullness(state: Uint8Array) {
  const stored = state.byteLength / documentLimit;
  // Below 3 MB it fits even if nothing compresses.
  return isVercel() && state.byteLength > 3_000_000
    ? Math.max(
        stored,
        packed("state", state).state.length / vercelDocumentLimit,
      )
    : stored;
}
export function isVercel() {
  return (
    process.env.VERCEL === "1" ||
    Boolean(
      process.env.VERCEL_ENV ||
        process.env.VERCEL_TARGET_ENV ||
        process.env.VERCEL_REGION ||
        process.env.VERCEL_URL,
    )
  );
}

export function deploymentReady() {
  if (!isVercel()) return true;
  if (
    process.env.VERCEL_ENV !== "production" ||
    (process.env.VERCEL_TARGET_ENV &&
      process.env.VERCEL_TARGET_ENV !== "production") ||
    process.env.SYNCROOM_BACKEND !== "supabase" ||
    !process.env.SYNCROOM_SUPABASE_SECRET_KEY?.trim() ||
    !process.env.SUPABASE_PUBLISHABLE_KEY?.trim()
  )
    return false;
  try {
    const { site, base } = settings();
    return site.startsWith("https://") && base.startsWith("https://");
  } catch {
    return false;
  }
}

export function checkHostedOrigin(request: NextRequest) {
  const { site } = settings();
  // The internal URL may be HTTP behind a TLS-terminating proxy. Never
  // derive the public origin from forwarded headers supplied by the caller.
  if (
    request.headers.get("host") !== new URL(site).host ||
    (request.headers.has("origin") && request.headers.get("origin") !== site)
  )
    throw new RequestError("Open Syncroom at " + site + " to sign in.", 403);
}

export class ServiceError extends Error {
  constructor(readonly status: number) {
    super("Hosted service request failed.");
  }
}

export async function service(path: string, init: RequestInit = {}) {
  const key = process.env.SYNCROOM_SUPABASE_SECRET_KEY;
  if (!deploymentReady() || !key || process.env.SYNCROOM_BACKEND !== "supabase")
    throw Error();
  const headers = new Headers(init.headers);
  headers.set("apikey", key);
  if (key.startsWith("eyJ")) headers.set("Authorization", "Bearer " + key);
  const result = await fetch(origin(process.env.SUPABASE_URL) + path, {
    ...init,
    headers,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([
      AbortSignal.timeout(15000),
      ...(init.signal ? [init.signal] : []),
    ]),
  });
  if (!result.ok) throw new ServiceError(result.status);
  return result;
}

export const bucket = "syncroom-v2-files";
export async function privateBucket() {
  const info = await (await service("/storage/v1/bucket/" + bucket)).json();
  if (info.public !== false) throw Error();
}

export async function rpc(
  actor: string | null,
  input: Input,
  signal?: AbortSignal,
  name = "syncroom_v2",
) {
  const response = await service("/rest/v1/rpc/" + name, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ p_actor: actor, p_input: input }),
  });
  const data = await response.json();
  if (data.error) throw new RequestError(data.error, data.status);
  return data;
}

// live-sync-v2.sql is optional. Without it PostgREST answers 404, and reads go
// through syncroom_v2 as before. Look again each minute, not on every poll.
let pollMissingUntil = 0;
async function readRoom(actor: string, input: Input, signal: AbortSignal) {
  if (Date.now() >= pollMissingUntil) {
    try {
      return await rpc(actor, input, signal, "syncroom_v2_poll");
    } catch (error) {
      if (!(error instanceof ServiceError) || error.status !== 404) throw error;
      pollMissingUntil = Date.now() + 60000;
    }
  }
  return rpc(actor, { ...input, action: "sync" }, signal);
}

// Reading back a large document after every change is slow and costs egress.
// Keep the last few for a minute. The database still checks access and names
// the current version each time, and rejects a save made on an older one.
const held = new Map<string, { version: number; state: Buffer; at: number }>();
function hold(roomId: string, version: number, state: Buffer, at: number) {
  held.delete(roomId);
  if (state.byteLength < 500_000) return;
  held.set(roomId, { version, state, at });
  for (const id of held.keys()) {
    if (held.size <= 4) break;
    held.delete(id);
  }
}

async function sync(actor: string, name: string, input: Input) {
  const { roomId, clientId, cursor, update } = input;
  const known = Number.isSafeInteger(input.known) ? input.known : undefined;
  const signal = AbortSignal.timeout(30000);
  // A conflict invalidates both the merged snapshot and the outgoing delta.
  for (let attempt = 0; attempt < 8; attempt++) {
    // A tab that asks for everything gets it from the database.
    const kept =
      !attempt && (update !== undefined || known !== undefined)
        ? held.get(String(roomId))
        : undefined;
    const use = kept && Date.now() - kept.at < 60000 ? kept : undefined;
    const { state, version, role, peers, topic } = await readRoom(
      actor,
      {
        roomId,
        clientId,
        cursor,
        known: use ? use.version : known,
        writing: update !== undefined && !use,
      },
      signal,
    );
    if (role === "viewer" && update !== undefined)
      throw new RequestError("You have view-only access.", 403);
    // A tab names the topic it hears. Answer when that is no longer the room's.
    const live =
      topic && typeof input.topic === "string" && input.topic !== topic
        ? listenPass(topic)
        : undefined;
    // Nothing was saved since the version this tab already holds.
    if (update === undefined && version === known)
      return { role, peers, version, live };
    const bytes =
      state === undefined && use
        ? use.state
        : (Buffer.from(state, "base64") as Buffer);
    const readAt = state === undefined && use ? use.at : Date.now();
    if (state !== undefined) hold(String(roomId), version, bytes, readAt);
    const { merged, incoming, delta } = mergeDocument(bytes, input, {
      id: actor,
      name,
      owner: role === "owner",
    });
    const reply = {
      role,
      peers,
      version,
      live,
      capacity: fullness(merged ?? bytes),
      ...packed("update", delta),
    };
    if (isVercel()) {
      if (merged && reply.capacity > 1 && !bytes.equals(merged))
        throw new RequestError(
          "The merged document exceeds the hosted limit. This edit was not saved.",
          413,
        );
      if (Buffer.byteLength(JSON.stringify(reply)) > vercelBodyLimit)
        throw new RequestError(
          "The document response exceeds the hosted request limit.",
          413,
        );
    }
    if (merged && incoming && !bytes.equals(merged)) {
      try {
        const committed = await rpc(
          actor,
          {
            action: "commit",
            roomId,
            version,
            state: Buffer.from(merged).toString("base64"),
            update: Buffer.from(incoming).toString("base64"),
          },
          signal,
        );
        if (
          committed.version !== version + 1 &&
          !(committed.version === version && committed.duplicate === true)
        )
          throw Error();
        reply.version = committed.version;
        if (committed.duplicate) held.delete(String(roomId));
        else
          hold(String(roomId), committed.version, Buffer.from(merged), readAt);
      } catch (error) {
        held.delete(String(roomId));
        if (error instanceof RequestError && error.status === 409) continue;
        throw error;
      }
    }
    return reply;
  }
  throw new RequestError("Concurrent changes. Retry synchronization.", 503);
}

export function failure(error: unknown) {
  if (error instanceof RequestError || error instanceof HostedAuthError)
    return NextResponse.json(
      { error: error.message },
      { status: error.status },
    );
  return NextResponse.json(
    { error: "Hosted service unavailable." },
    { status: 503 },
  );
}
export async function hostedPost(request: NextRequest, input: Input) {
  try {
    checkHostedOrigin(request);
    const auth = await hostedAuth(request, input);
    if (auth) return auth;
    const session = await hostedSession(request);
    const actor = session?.user.id;
    const { action, roomId, title, email, password, role, userId, token } =
      input;
    if (!actor || (action === "sync" && actor !== userId))
      throw new RequestError("Sign in again.", 401);
    // An older tab may now share another account's cookies. userId can be
    // the target of an access change, so check the expected actor separately.
    if (input.expectedActorId !== undefined && input.expectedActorId !== actor)
      throw new RequestError("Account changed. Reopen Syncroom.", 409);
    if (action === "sync")
      return NextResponse.json(await sync(actor, session.user.name, input));
    if (
      ["versions", "saveVersion", "previewVersion", "restoreVersion"].includes(
        String(action),
      )
    ) {
      const { versionId } = input;
      const result = await rpc(actor, {
        action,
        roomId,
        versionId,
        requestId: input.requestId,
        name: typeof input.name === "string" ? input.name.trim() : undefined,
      });
      // The copy has its own files, so give it the pictures it shows.
      if (action === "restoreVersion") {
        const { state } = await rpc(actor, {
          action: "previewVersion",
          roomId,
          versionId,
        });
        await copyPictures(
          Buffer.from(state, "base64"),
          String(roomId).trim().toLowerCase(),
          result.roomId,
        );
      }
      return NextResponse.json(
        typeof result.state === "string"
          ? packed("state", Buffer.from(result.state, "base64"))
          : result,
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (action === "emailInvite") {
      const { site } = settings();
      if (request.headers.get("origin") !== site)
        throw new RequestError("Invalid origin.", 403);
      const config = mailConfiguration(site);
      if (!config)
        throw new RequestError(
          "Email delivery is unavailable. Copy the link instead.",
          503,
        );
      if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
        throw new RequestError("Invalid invitation.");
      // Never accept a client-chosen recipient, sender, URL or message.
      const claim = await rpc(actor, { action: "claimMail", roomId, token });
      const delivery = await sendInvitation(config, claim.email, token);
      return NextResponse.json(
        { delivery },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (action === "invite") {
      const invitation = await rpc(actor, { action, roomId, role, email });
      return NextResponse.json(
        {
          token: invitation.token,
          mailEnabled: !!mailConfiguration(settings().site),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (
      ![
        "list",
        "create",
        "join",
        "room",
        "leave",
        "rename",
        "access",
        "delete",
      ].includes(String(action))
    )
      throw new RequestError("Unknown action.");
    const first = action === "create" ? firstState(input) : undefined;
    if (first && fullness(first) > 1)
      throw new RequestError("Document exceeds the hosted limit.", 413);
    return NextResponse.json(
      await rpc(actor, {
        action,
        roomId,
        title,
        email,
        password,
        role,
        userId,
        token,
        state: first && Buffer.from(first).toString("base64"),
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
