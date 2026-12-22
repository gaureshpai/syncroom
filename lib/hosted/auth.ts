import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";

type Input = Record<string, unknown>;
type User = { id: string; email: string; name: string };
type Session = { user: User; accessToken: string };
type AuthResult = {
  user?: unknown;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error_code?: string;
};
export class HostedAuthError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function unavailable() {
  return new HostedAuthError(
    "Sign-in service unavailable. Try again later.",
    503,
  );
}

export function origin(value: string | undefined) {
  if (!value || !URL.canParse(value)) throw unavailable();
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw unavailable();
  return url.origin;
}

export function settings() {
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (process.env.SYNCROOM_BACKEND !== "supabase" || !key) throw unavailable();
  const site = origin(process.env.SYNCROOM_SITE_URL);
  return {
    site,
    key,
    base: origin(process.env.SUPABASE_URL) + "/auth/v1",
    callback: site + "/api/auth/callback",
  };
}

async function auth(
  path: string,
  body?: Input,
  token?: string,
): Promise<AuthResult> {
  const { base, key } = settings();
  const response = await fetch(base + path, {
    method: body ? (path === "/user" ? "PUT" : "POST") : "GET",
    headers: {
      apikey: key,
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  }).catch(() => {
    throw unavailable();
  });
  if (response.status === 204) return {};
  const data: AuthResult = await response.json().catch(() => {
    throw unavailable();
  });
  if (!data || typeof data !== "object" || response.status >= 500)
    throw unavailable();
  if (response.ok) return data;
  if (response.status === 429)
    throw new HostedAuthError(
      "Too many requests. Please wait and try again.",
      429,
    );
  if (path.startsWith("/recover?") && response.status < 500) {
    // Return the same result for unknown and registered addresses.
    if (data.error_code === "user_not_found") return {};
    throw new HostedAuthError(
      "Could not request a password reset. Try again later.",
    );
  }
  if (path === "/user" && body && [400, 422].includes(response.status))
    throw new HostedAuthError(
      "Choose a different, stronger password and try again.",
    );
  if (data.error_code === "email_not_confirmed")
    throw new HostedAuthError("Verify your email before signing in.", 403);
  if (path.startsWith("/signup"))
    throw new HostedAuthError(
      "Could not create an account. Check your email address and password.",
    );
  throw new HostedAuthError(
    "Sign-in failed. Check your credentials or sign in again.",
    401,
  );
}

function profile(value: unknown): User {
  const info = value as {
    id?: unknown;
    email?: unknown;
    email_confirmed_at?: unknown;
    user_metadata?: Input;
  };
  if (
    typeof info?.id !== "string" ||
    !info.id ||
    typeof info.email !== "string" ||
    !info.email
  )
    throw unavailable();
  if (
    typeof info.email_confirmed_at !== "string" ||
    !Number.isFinite(Date.parse(info.email_confirmed_at))
  )
    throw new HostedAuthError("Verify your email before signing in.", 403);
  const metadata = info.user_metadata;
  const name = [
    metadata?.name,
    metadata?.full_name,
    info.email.split("@")[0],
  ].find((s): s is string => typeof s === "string" && !!s.trim());
  return {
    id: info.id,
    email: info.email,
    name: (name || "Member").trim().slice(0, 80),
  };
}

async function jar() {
  const secure = settings().site.startsWith("https:");
  const prefix = secure ? "__Host-syncroom-" : "syncroom-";
  const store = await cookies();
  function set(key: string, value: string, maxAge: number) {
    store.set(prefix + key, value, {
      secure,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge,
    });
  }
  return {
    set,
    clear: (key: string) => set(key, "", 0),
    read: (key: string) => store.get(prefix + key)?.value,
  };
}

type Jar = Awaited<ReturnType<typeof jar>>;
function save(store: Jar, data: AuthResult): Session {
  const {
    access_token: accessToken,
    refresh_token: refresh,
    expires_in: age,
  } = data;
  if (!accessToken || !refresh || typeof age !== "number" || age <= 0)
    throw unavailable();
  const user = profile(data.user);
  store.set("access", accessToken, Math.max(1, age - 30));
  store.set("refresh", refresh, 60 * 60 * 24 * 30);
  return { user, accessToken };
}

function clearSession(store: Jar) {
  store.clear("access");
  store.clear("refresh");
}

function clearPendingSignIn(store: Jar) {
  store.clear("pkce");
  store.clear("return");
  store.clear("recovery");
}

// Coalesce concurrent polls while Supabase rotates a refresh token.
const pending = new Map<string, Promise<AuthResult>>();
async function verifiedSession(store: Jar): Promise<Session | null> {
  const accessToken = store.read("access");
  if (accessToken) {
    try {
      return {
        user: profile(await auth("/user", undefined, accessToken)),
        accessToken,
      };
    } catch (error) {
      if (!(error instanceof HostedAuthError) || error.status !== 401)
        throw error;
    }
  }
  const token = store.read("refresh");
  if (!token) return null;
  let task = pending.get(token);
  if (!task) {
    task = auth("/token?grant_type=refresh_token", {
      refresh_token: token,
    }).finally(() => pending.delete(token));
    pending.set(token, task);
  }
  try {
    return save(store, await task);
  } catch (error) {
    if (!(error instanceof HostedAuthError) || error.status !== 401)
      throw error;
    clearSession(store);
    return null;
  }
}

async function session(store: Jar): Promise<Session | null> {
  // An earlier poll can finish rotating credentials after recovery starts.
  if (store.read("recovery")) {
    clearSession(store);
    return null;
  }
  try {
    return await verifiedSession(store);
  } catch (error) {
    if (error instanceof HostedAuthError && error.status === 403) {
      clearSession(store);
      return null;
    }
    throw error;
  }
}

export async function hostedSession(_request: NextRequest) {
  return session(await jar());
}

// Never put room invitation secrets into OAuth URLs or arbitrary redirect targets.
function destination(next: unknown) {
  const url = new URL("/", settings().site);
  if (typeof next === "string" && next.startsWith("/?")) {
    const params = new URLSearchParams(next.slice(2));
    for (const key of ["invite", "room"]) {
      const value = params.get(key);
      if (value && /^[a-zA-Z0-9_-]{1,256}$/.test(value)) {
        url.searchParams.set(key, value);
        break;
      }
    }
  }
  return url;
}

function pkce(store: Jar, next: unknown, recovery = false) {
  // Bind the purpose into the challenged bytes. The callback URL cannot
  // switch an email recovery into a normal sign-in or vice versa.
  const verifier =
    (recovery ? "recover." : "") + randomBytes(48).toString("base64url");
  store.clear("recovery");
  store.set("pkce", verifier, 3600);
  store.set("return", destination(next).search, 3600);
  return {
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "s256",
  };
}

export async function hostedAuth(
  request: NextRequest,
  input: Input,
): Promise<NextResponse | null> {
  const action = input.action;
  if (
    ![
      "session",
      "signup",
      "login",
      "logout",
      "google",
      "recover",
      "resetPassword",
    ].includes(String(action))
  )
    return null;
  const { base, callback } = settings();
  const store = await jar();
  const json = (body: Input) =>
    NextResponse.json(
      { backend: "supabase", ...body },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  if (action === "session" && store.read("recovery")) {
    clearSession(store);
    return json({ user: null, recovery: true });
  }
  if (action === "session")
    return json({ user: (await session(store))?.user ?? null });
  if (action === "logout") {
    let revocationUnconfirmed = false;
    // A stale account control must not cancel another tab's recovery or
    // clear credentials when the Auth service cannot verify the actor.
    let current: Session | null = null;
    if (input.expectedActorId !== undefined) {
      if (store.read("recovery") || store.read("pkce"))
        throw new HostedAuthError("Account changed. Reopen Syncroom.", 409);
      current = await session(store);
      if (!current || current.user.id !== input.expectedActorId)
        throw new HostedAuthError("Account changed. Reopen Syncroom.", 409);
    }
    try {
      current ??= await session(store);
      if (current) await auth("/logout?scope=local", {}, current.accessToken);
    } catch (error) {
      if (!(error instanceof HostedAuthError)) throw error;
      revocationUnconfirmed = true;
    } finally {
      clearSession(store);
      clearPendingSignIn(store);
    }
    return json(
      revocationUnconfirmed
        ? { user: null, revocationUnconfirmed }
        : { user: null },
    );
  }
  if (action === "google") {
    const query = new URLSearchParams({
      provider: "google",
      redirect_to: callback,
      ...pkce(store, input.next),
    });
    return json({ url: base + "/authorize?" + query });
  }
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const password = input.password;
  if (
    (action === "recover" || action === "resetPassword") &&
    request.headers.get("origin") !== settings().site
  )
    throw new HostedAuthError("Invalid origin.", 403);
  if (action === "resetPassword") {
    const token = store.read("recovery");
    if (!token)
      throw new HostedAuthError("Request a new password reset link.", 401);
    clearSession(store);
    if (
      typeof password !== "string" ||
      password.length < 8 ||
      password.length > 256
    )
      throw new HostedAuthError("Enter a password with 8 to 256 characters.");
    try {
      await auth("/user", { password }, token);
    } catch (error) {
      if (error instanceof HostedAuthError && error.status === 401) {
        store.clear("recovery");
        throw new HostedAuthError(
          "This link expired. Request a new password reset link.",
          401,
        );
      }
      throw error;
    }
    store.clear("recovery");
    // The password has already changed. A logout outage must not prompt
    // the user to submit the new password a second time.
    await auth("/logout?scope=local", {}, token).catch(() => {});
    return json({ user: null });
  }
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254)
    throw new HostedAuthError("Enter a valid email.");
  if (action === "recover") {
    await auth("/recover?redirect_to=" + encodeURIComponent(callback), {
      email,
      ...pkce(store, undefined, true),
    });
    return json({ user: null });
  }
  if (
    typeof password !== "string" ||
    !password ||
    password.length > 256 ||
    (action === "signup" && password.length < 8)
  )
    throw new HostedAuthError(
      "Enter a valid password (8 to 256 characters for new accounts).",
    );
  if (action === "signup") {
    const name =
      typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
    const result = await auth(
      "/signup?redirect_to=" + encodeURIComponent(callback),
      {
        email,
        password,
        data: { name: name || email.split("@")[0] },
        ...pkce(store, input.next),
      },
    );
    if (!result.access_token)
      return json({ user: null, verificationRequired: true });
    clearPendingSignIn(store);
    return json({ user: save(store, result).user });
  }
  const result = await auth("/token?grant_type=password", { email, password });
  const { user } = save(store, result);
  // An older confirmation or Google callback must not replace this account.
  clearPendingSignIn(store);
  return json({ user });
}

export async function hostedCallback(request: NextRequest) {
  if (process.env.SYNCROOM_BACKEND !== "supabase")
    return new NextResponse(null, { status: 404 });
  const store = await jar();
  const verifier = store.read("pkce");
  const url = destination("/" + (store.read("return") ?? ""));
  const code = request.nextUrl.searchParams.get("code");
  try {
    if (
      request.nextUrl.searchParams.has("error") ||
      request.nextUrl.searchParams.getAll("code").length !== 1 ||
      !code ||
      code.length > 2048 ||
      !verifier
    )
      throw new HostedAuthError("Missing sign-in code.");
    const result = await auth("/token?grant_type=pkce", {
      auth_code: code,
      code_verifier: verifier,
    });
    if (verifier.startsWith("recover.")) {
      profile(result.user);
      if (
        !result.access_token ||
        typeof result.expires_in !== "number" ||
        result.expires_in <= 0
      )
        throw unavailable();
      clearPendingSignIn(store);
      clearSession(store);
      // Never store the recovery refresh token or authorize room requests.
      store.set(
        "recovery",
        result.access_token,
        Math.min(600, result.expires_in),
      );
    } else {
      save(store, result);
      clearPendingSignIn(store);
    }
  } catch {
    url.searchParams.set("authError", "callback");
  }
  // An explicit empty fragment prevents inheriting tokens from an unexpected
  // implicit-flow redirect (fragments never reach this server-side handler).
  url.hash = "#";
  const response = NextResponse.redirect(url, 303);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
