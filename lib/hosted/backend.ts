import { mailConfiguration, sendInvitation } from "./mail";
import { type NextRequest, NextResponse } from "next/server";
import { type Input, RequestError } from "../server/auth";
import { listenPass } from "./listen";
import { mergeDocument, seed } from "../server/rooms";
import {
  HostedAuthError,
  hostedAuth,
  hostedSession,
  origin,
  settings,
} from "./auth";

// Vercel's buffered request and response limit is 4.5 MB. Leave room for
// framing, and for base64 expansion and presence data on a fresh sync.
export const vercelBodyLimit = 4_400_000;
const vercelDocumentLimit = 3_000_000;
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

class ServiceError extends Error {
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

async function sync(actor: string, name: string, input: Input) {
  const { roomId, clientId, cursor, update } = input;
  const known = Number.isSafeInteger(input.known) ? input.known : undefined;
  const signal = AbortSignal.timeout(30000);
  // A conflict invalidates both the merged snapshot and the outgoing delta.
  for (let attempt = 0; attempt < 8; attempt++) {
    const { state, version, role, peers, topic } = await readRoom(
      actor,
      { roomId, clientId, cursor, known, writing: update !== undefined },
      signal,
    );
    // A tab names the topic it hears. Answer when that is no longer the room's.
    const live =
      topic && typeof input.topic === "string" && input.topic !== topic
        ? listenPass(topic)
        : undefined;
    // Nothing was saved since the version this tab already holds.
    if (state === undefined && update === undefined && version === known)
      return { role, peers, version, live };
    const bytes = Buffer.from(state, "base64");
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
      capacity:
        (merged ?? bytes).byteLength /
        (isVercel() ? vercelDocumentLimit : 8_000_000),
      update: Buffer.from(delta).toString("base64"),
    };
    if (isVercel()) {
      if (
        merged &&
        merged.byteLength > vercelDocumentLimit &&
        !bytes.equals(merged)
      )
        throw new RequestError(
          "The merged document exceeds the 3 MB hosted limit. This edit was not saved.",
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
      } catch (error) {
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
      return NextResponse.json(
        await rpc(actor, {
          action,
          roomId,
          versionId: input.versionId,
          requestId: input.requestId,
          name: typeof input.name === "string" ? input.name.trim() : undefined,
        }),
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
        state:
          action === "create"
            ? Buffer.from(seed()).toString("base64")
            : undefined,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
