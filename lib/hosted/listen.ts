import { createHmac, createPrivateKey, sign } from "node:crypto";
import { origin } from "./auth";

/** What a tab needs to hear that its room changed. It grants nothing else. */
export type ListenPass = {
  url: string;
  key: string;
  topic: string;
  token: string;
  /** Seconds, so a wrong clock in the browser cannot stretch it. */
  ttl: number;
};
const ttl = 300;
const encode = (data: object) =>
  Buffer.from(JSON.stringify(data)).toString("base64url");

/** Accept an imported private key as a JWK, or the project's shared secret. */
function signed(secret: string, payload: object) {
  if (!secret.startsWith("{")) {
    const text = encode({ alg: "HS256", typ: "JWT" }) + "." + encode(payload);
    return (
      text + "." + createHmac("sha256", secret).update(text).digest("base64url")
    );
  }
  const jwk = JSON.parse(secret);
  const alg = jwk.kty === "RSA" ? "RS256" : "ES256";
  const text =
    encode({ alg, typ: "JWT", kid: jwk.kid }) + "." + encode(payload);
  const key = createPrivateKey({ key: jwk, format: "jwk" });
  const signature = sign("sha256", Buffer.from(text), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return text + "." + signature.toString("base64url");
}

let reported = false;
/** Undefined leaves the tab polling, which is also what happens when unset. */
export function listenPass(topic: string): ListenPass | undefined {
  const secret = process.env.SYNCROOM_REALTIME_SIGNING_KEY?.trim();
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!secret || !key) return;
  const now = Math.floor(Date.now() / 1000);
  try {
    return {
      url: origin(process.env.SUPABASE_URL),
      key,
      topic,
      // No user ID: Auth rejects this token, and policies that look for a
      // user find none. It opens one topic until it expires.
      token: signed(secret, {
        role: "authenticated",
        aud: "authenticated",
        iat: now,
        exp: now + ttl,
        syncroom_topic: topic,
      }),
      ttl,
    };
  } catch {
    if (!reported)
      console.error("Live updates are off: unusable realtime signing key.");
    reported = true;
  }
}
