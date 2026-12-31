import { editorAvailable } from "../../../lib/cutover";
import { outdatedTab } from "../../../lib/editor-version";
import { siteMode, unavailable } from "../../../lib/site-mode";
import { type NextRequest, NextResponse } from "next/server";
import {
  checkHostedOrigin,
  deploymentReady,
  hostedPost,
  isVercel,
  vercelBodyLimit,
} from "../../../lib/hosted/backend";
import {
  authenticate,
  currentUser,
  digest,
  type Input,
  RequestError,
  roomHash,
  sessionAge,
} from "../../../lib/server/auth";
import { database, transaction } from "../../../lib/server/database";
import { firstState, roomAction } from "../../../lib/server/rooms";
export const maxDuration = 60;
export const runtime = "nodejs";
const cookie = "syncroom-session";

async function parse(request: NextRequest): Promise<Input> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    throw new RequestError("Expected JSON.", 415);
  const origin = request.headers.get("origin");
  // A malformed Origin must fail closed without throwing a URL parse error.
  if (
    process.env.SYNCROOM_BACKEND !== "supabase" &&
    origin !== null &&
    origin !== request.nextUrl.protocol + "//" + request.headers.get("host")
  )
    throw new RequestError("Cross-origin request denied.", 403);
  const limit = isVercel() ? vercelBodyLimit : 12_000_000;
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError("Missing request body.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new RequestError("Request too large.", 413);
    }
    chunks.push(value);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString());
    if (typeof input?.action === "string") return input;
  } catch {}
  throw new RequestError("Invalid request.");
}

export async function POST(request: NextRequest) {
  if (siteMode() !== "editor") return unavailable();
  try {
    if (!deploymentReady())
      throw new RequestError("Hosted service unavailable.", 503);
    const input = await parse(request);
    // Refuse before reading or writing. An editor deletes content it does not
    // know, so an old tab must not receive newer documents either.
    if (input.action === "sync" && outdatedTab(input.editorVersion))
      throw new RequestError(
        "This tab is out of date. Reload it to keep editing. Unsent edits stay in this browser.",
        409,
      );
    if (process.env.SYNCROOM_BACKEND === "supabase") {
      checkHostedOrigin(request);
      // Sign-out must clear cookies even during a database outage.
      if (input.action !== "logout" && !(await editorAvailable()))
        return unavailable();
      return hostedPost(request, input);
    }
    if (
      process.env.SYNCROOM_BACKEND &&
      process.env.SYNCROOM_BACKEND !== "sqlite"
    )
      throw new RequestError("Invalid backend.", 503);
    const token = request.cookies.get(cookie)?.value ?? "";
    if (
      input.expectedActorId !== undefined &&
      currentUser(token)?.id !== input.expectedActorId
    )
      throw new RequestError("Account changed. Reopen Syncroom.", 409);
    if (input.action === "logout") {
      database()
        .prepare("DELETE FROM sessions WHERE digest=?")
        .run(digest(token));
      const response = NextResponse.json({ user: null });
      response.cookies.delete(cookie);
      return response;
    }
    if (input.action === "signup" || input.action === "login") {
      const next = await authenticate(input, token);
      const response = NextResponse.json({ user: currentUser(next) });
      response.cookies.set(cookie, next, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: request.nextUrl.protocol === "https:",
        maxAge: sessionAge,
      });
      return response;
    }
    const user = currentUser(token);
    if (input.action === "session")
      return NextResponse.json({ user: user ?? null });
    if (!user || (input.action === "sync" && user.id !== input.userId))
      throw new RequestError("Sign in again.", 401);
    const hash = await roomHash(input);
    // Read an upload before taking the write lock.
    const first = input.action === "create" ? firstState(input) : undefined;
    return NextResponse.json(
      transaction((db) => roomAction(db, input, user.id, hash, first)),
    );
  } catch (error) {
    if (error instanceof RequestError)
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    console.error("Syncroom request failed", error);
    return NextResponse.json(
      { error: "Unable to complete the request." },
      { status: 500 },
    );
  }
}
