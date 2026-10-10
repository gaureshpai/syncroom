import { createHash, timingSafeEqual } from "node:crypto";

export function serverConfig(env = process.env) {
  const token = env.SYNCROOM_WS_TOKEN;
  if (!token || token.length < 32 || !/^[A-Za-z0-9_-]+$/.test(token))
    throw new Error(
      "Set SYNCROOM_WS_TOKEN to a base64url secret of at least 32 characters",
    );
  const origins = new Set(
    (env.SYNCROOM_WS_ORIGINS ?? "")
      .split(",")
      .filter(Boolean)
      .map((value) => {
        const url = new URL(value.trim());
        if (
          !["http:", "https:"].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.origin !== value.trim()
        )
          throw new Error(
            "SYNCROOM_WS_ORIGINS must contain exact HTTP(S) origins",
          );
        return url.origin;
      }),
  );
  if (!origins.size)
    throw new Error("Set SYNCROOM_WS_ORIGINS to allowed browser origins");
  const port = Number(env.PORT ?? 1234);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid PORT");
  return { token, origins, host: env.HOST ?? "127.0.0.1", port };
}
export function authorizeUpgrade(request, config) {
  if (!/^\/[a-z0-9]{8}$/.test(request.url ?? "")) return 404;
  if (
    typeof request.headers.origin !== "string" ||
    !config.origins.has(request.headers.origin)
  )
    return 403;
  const protocols = (request.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((value) => value.trim());
  if (protocols.length !== 2 || protocols[0] !== "syncroom") return 401;
  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(protocols[1]), digest(config.token))
    ? 101
    : 401;
}
