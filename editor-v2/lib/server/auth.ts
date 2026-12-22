import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { database } from "./database";

export type Input = Record<string, unknown>;
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function field(input: Input, key: string, max = 120) {
  const raw = input[key];
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > max)
    throw new RequestError("Invalid " + key + ".");
  return value;
}

export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const sessionAge = 30 * 86400;
const derive = promisify(scrypt);

async function passwordHash(input: Input, min: number, stored?: string) {
  const value = input.password;
  if (typeof value !== "string" || value.length < min || value.length > 256)
    throw new RequestError(`Use a password with ${min} to 256 characters.`);
  const salt = stored?.split(".")[0] ?? newToken();
  const key = (await derive(value, salt, 64)) as Buffer;
  const hash = salt + "." + key.toString("hex");
  if (stored && !timingSafeEqual(Buffer.from(stored), Buffer.from(hash)))
    throw new RequestError(
      min === 4
        ? "Invalid room code or password."
        : "Invalid email or password.",
      401,
    );
  return hash;
}

export async function roomHash(input: Input) {
  if (input.action === "create" && input.password)
    return passwordHash(input, 4);
  if (input.action === "join" && !input.token && input.password) {
    const stored = database()
      .prepare("SELECT hash FROM rooms WHERE id=?")
      .get(field(input, "roomId").toLowerCase());
    return passwordHash(input, 4, stored?.hash as string | undefined);
  }
  return null;
}

export function currentUser(token: string) {
  return database()
    .prepare(
      "SELECT id,email,name FROM users JOIN sessions ON userId=id WHERE digest=? AND expires>?",
    )
    .get(digest(token), Date.now()) as
    | { id: string; email: string; name: string }
    | undefined;
}

export async function authenticate(input: Input, oldToken: string) {
  const db = database();
  const email = field(input, "email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new RequestError("Enter a valid email.");
  const existing = db
    .prepare("SELECT id, hash FROM users WHERE email=?")
    .get(email);
  const signup = input.action === "signup";
  const hash = await passwordHash(
    input,
    8,
    signup ? undefined : (existing?.hash as string | undefined),
  );
  if (!signup && !existing)
    throw new RequestError("Invalid email or password.", 401);
  const id = signup ? randomUUID() : String(existing?.id);
  if (signup) {
    const name = input.name
      ? field(input, "name", 80)
      : email.split("@")[0].slice(0, 80);
    const result = db
      .prepare(
        "INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING",
      )
      .run(id, email, name, hash);
    if (!result.changes)
      throw new RequestError("Email already registered.", 409);
  }
  const token = newToken();
  db.prepare("DELETE FROM sessions WHERE expires<=? OR digest=?").run(
    Date.now(),
    digest(oldToken),
  );
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
    digest(token),
    id,
    Date.now() + sessionAge * 1000,
  );
  return token;
}
