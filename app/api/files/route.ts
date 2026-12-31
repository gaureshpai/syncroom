import { editorAvailable } from "../../../lib/cutover";
import { siteMode, unavailable } from "../../../lib/site-mode";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { hostedSession, origin } from "../../../lib/hosted/auth";
import {
  bucket,
  checkHostedOrigin,
  deploymentReady,
  failure,
  isVercel,
  privateBucket,
  rpc,
  ServiceError,
  service,
} from "../../../lib/hosted/backend";
import { pictureKey, pictureType } from "../../../lib/pictures";
import { RequestError } from "../../../lib/server/auth";
import { readPicture, savePicture } from "../../../lib/server/pictures";

const valid = /^[a-f0-9-]{36}-[a-zA-Z0-9_.-]{1,100}$/;
export const runtime = "nodejs";
export const maxDuration = 60;
async function upload(request: NextRequest) {
  const limit = isVercel() ? 4_000_000 : 5 * 1024 * 1024;
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError("Choose a file.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new RequestError(
        isVercel()
          ? "Maximum file size is 4 MB."
          : "Maximum file size is 5 MiB.",
        413,
      );
    }
    chunks.push(value);
  }
  if (!size) throw new RequestError("Empty file.");
  return new Uint8Array(Buffer.concat(chunks));
}

/** Send a picture so that a browser can only draw it, never run it. */
function picture(key: string, data: BodyInit | null) {
  return new Response(data, {
    headers: {
      "Content-Disposition": "inline",
      "Content-Type": pictureType(key) ?? "application/octet-stream",
      // A key is never reused. Expire soon, because access can be withdrawn.
      "Cache-Control": "private, max-age=3600",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** SQLite keeps no attachments, only the pictures inside documents. */
async function localPicture(request: NextRequest) {
  try {
    const query = request.nextUrl.searchParams;
    const roomId = query.get("roomId") ?? "";
    const key = query.get("picture");
    if (key === null) return unavailable();
    if (!pictureKey.test(key)) throw new RequestError("Invalid file.");
    const token = request.cookies.get("syncroom-session")?.value ?? "";
    if (request.method === "GET")
      return picture(key, new Blob([readPicture(token, roomId, key)]));
    if (
      request.headers.get("origin") !==
      request.nextUrl.protocol + "//" + request.headers.get("host")
    )
      throw new RequestError("Cross-origin request denied.", 403);
    const data = await upload(request);
    savePicture(token, roomId, key, data, query.get("expectedActorId"));
    return Response.json({ key });
  } catch (error) {
    return failure(error);
  }
}

async function files(request: NextRequest) {
  if (siteMode() !== "editor") return unavailable();
  if (process.env.SYNCROOM_BACKEND === "sqlite") return localPicture(request);
  if (process.env.SYNCROOM_BACKEND !== "supabase") return unavailable();
  if (!deploymentReady()) return new Response(null, { status: 503 });

  try {
    checkHostedOrigin(request);
    const writing = request.method === "POST";
    if (
      writing &&
      request.headers.get("origin") !== origin(process.env.SYNCROOM_SITE_URL)
    )
      throw new RequestError("Invalid origin.", 403);
    if (!(await editorAvailable())) return unavailable();
    const session = await hostedSession(request);
    if (!session) throw new RequestError("Sign in again.", 401);
    const query = request.nextUrl.searchParams;
    const expected = query.get("expectedActorId");
    if (expected !== null && expected !== session.user.id)
      throw new RequestError("Account changed. Reopen Syncroom.", 409);
    const roomId = query.get("roomId");
    if (!roomId || !/^[a-f0-9]{12}$/.test(roomId))
      throw new RequestError("Invalid room.");
    const body = writing ? await upload(request) : null;
    const [{ room }] = await Promise.all([
      rpc(session.user.id, { action: "room", roomId }),
      privateBucket(),
    ]);
    if (
      room.id !== roomId ||
      !["owner", "editor", "viewer"].includes(room.role)
    )
      throw new RequestError("Access denied.", 403);
    const root = "/storage/v1/object/";
    const path = bucket + "/" + roomId + "/";
    const shown = query.get("picture");
    if (shown !== null && !pictureKey.test(shown))
      throw new RequestError("Invalid file.");
    if (body) {
      if (room.role === "viewer") throw new RequestError("View only.", 403);
      const name = (query.get("name") || "file")
        .replace(/[^a-zA-Z0-9_.-]/g, "_")
        .slice(0, 100);
      const key = shown ?? randomUUID() + "-" + name;
      try {
        await service(root + path + key, {
          method: "POST",
          body,
          headers: {
            "Content-Type": "application/octet-stream",
            "x-upsert": "false",
          },
        });
      } catch (error) {
        // The reply to an earlier attempt was lost. Keep what it stored.
        if (!shown || !(error instanceof ServiceError) || error.status >= 500)
          throw error;
        await service(root + "info/" + path + key);
      }
      return Response.json({ key });
    }
    if (shown !== null) {
      const data = await service(root + "authenticated/" + path + shown);
      return picture(shown, data.body);
    }
    const key = query.get("key");
    if (key !== null) {
      if (!valid.test(key)) throw new RequestError("Invalid file.");
      const data = await service(root + "authenticated/" + path + key);
      return new Response(data.body, {
        headers: {
          "Content-Disposition": 'attachment; filename="' + key.slice(37) + '"',
          "Content-Type": "application/octet-stream",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const raw = query.get("offset") ?? "0";
    if (!/^(0|[1-9]\d{0,8})$/.test(raw))
      throw new RequestError("Invalid offset.");
    const offset = Number(raw);
    const pageSize = 100;
    const items = await (
      await service(root + "list/" + bucket, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: roomId + "/",
          offset,
          limit: pageSize + 1,
          sortBy: { column: "created_at", order: "desc" },
        }),
      })
    ).json();
    return Response.json(
      {
        uploadLimit: isVercel() ? 4_000_000 : 5 * 1024 * 1024,
        nextOffset: items.length > pageSize ? offset + pageSize : null,
        keys: items
          .slice(0, pageSize)
          .map((item: { name: string }) => item.name)
          // Pictures in the text are not attachments.
          .filter((name: string) => valid.test(name) && !pictureKey.test(name)),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return failure(error);
  }
}

export { files as GET, files as POST };
