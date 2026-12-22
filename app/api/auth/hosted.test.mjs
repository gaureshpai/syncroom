// Run with node --experimental-strip-types --test app/api/auth/hosted.test.mjs
// Node 22.15+ provides registerHooks for resolving Next's extensionless imports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { test } from "node:test";

test("Supabase sessions and PKCE callbacks with a mock identity provider", async (t) => {
  const require = createRequire(import.meta.url);
  const store = new Map();
  const hooks = registerHooks({
    resolve(id, context, next) {
      return next(
        ["next/server", "next/headers"].includes(id) ? id + ".js" : id,
        context,
      );
    },
  });
  t.after(() => hooks.deregister());
  t.mock.method(require("next/headers"), "cookies", async () => ({
    get: (key) => store.get(key),
    set(key, value, options) {
      assert.ok(
        options.httpOnly &&
          options.secure &&
          options.sameSite === "lax" &&
          options.path === "/",
      );
      if (options.maxAge === 0) store.delete(key);
      else store.set(key, { value });
    },
  }));
  const site = "https://app.example.org",
    provider = "https://id.example.org";
  Object.assign(process.env, {
    SYNCROOM_SITE_URL: site,
    SUPABASE_URL: provider,
    SUPABASE_PUBLISHABLE_KEY: "mock",
    SYNCROOM_BACKEND: "supabase",
  });
  const email = "test@example.org";
  const user = {
    id: "mock-id",
    email,
    email_confirmed_at: "2026-01-01",
    user_metadata: { full_name: "Test" },
  };
  const result = {
    user,
    access_token: "mock-access",
    refresh_token: "mock-refresh",
    expires_in: 3600,
  };
  let failingEndpoint,
    resetStatus = 200,
    updates = 0,
    recoveryRequests = 0,
    exchanges = 0,
    refreshes = 0,
    challenge,
    confirmed = false;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, provider);
    assert.equal(init.headers.apikey, "mock");
    if (url.pathname === failingEndpoint)
      return Response.json({}, { status: 503 });
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.pathname === "/auth/v1/recover") {
      recoveryRequests++;
      assert.equal(init.method, "POST");
      assert.equal(
        url.searchParams.get("redirect_to"),
        site + "/api/auth/callback",
      );
      assert.equal(body.code_challenge_method, "s256");
      challenge = body.code_challenge;
      if (body.email !== email)
        return Response.json({ error_code: "user_not_found" }, { status: 404 });
      return Response.json({});
    }
    if (url.pathname === "/auth/v1/signup") {
      assert.equal(
        url.searchParams.get("redirect_to"),
        site + "/api/auth/callback",
      );
      challenge = body.code_challenge;
      return Response.json({ email });
    }
    if (url.pathname === "/auth/v1/token") {
      switch (url.searchParams.get("grant_type")) {
        case "pkce":
          exchanges++;
          assert.equal(
            createHash("sha256").update(body.code_verifier).digest("base64url"),
            challenge,
          );
          assert.equal(body.auth_code, "mock-code");
          return Response.json(result);
        case "refresh_token":
          refreshes++;
          assert.equal(body.refresh_token, result.refresh_token);
          return Response.json(result);
        case "password":
          return Response.json(
            confirmed
              ? result
              : { ...result, user: { ...user, email_confirmed_at: null } },
          );
      }
    }
    assert.equal(init.headers.Authorization, "Bearer " + result.access_token);
    if (url.pathname === "/auth/v1/user" && init.method === "PUT") {
      updates++;
      assert.deepEqual(body, { password: "replacement-password" });
      return Response.json(resetStatus === 200 ? user : {}, {
        status: resetStatus,
      });
    }
    if (url.pathname === "/auth/v1/user") return Response.json(user);
    assert.equal(url.pathname + url.search, "/auth/v1/logout?scope=local");
    return new Response(null, { status: 204 });
  });
  const { hostedAuth, hostedCallback, hostedSession, HostedAuthError } =
    await import("../../../lib/hosted/auth.ts");
  const call = async (action, next) =>
    (
      await hostedAuth({}, { action, next, email, password: "test-only" })
    ).json();
  const callback = () =>
    hostedCallback({
      nextUrl: new URL(site + "/api/auth/callback?code=mock-code"),
    });
  assert.deepEqual(await call("session"), { backend: "supabase", user: null });
  await assert.rejects(
    call("login"),
    (e) => e instanceof HostedAuthError && e.status === 403,
  );
  assert.equal(store.size, 0);
  assert.equal(
    (await call("signup", "/?invite=test_invite")).verificationRequired,
    true,
  );
  assert.equal(
    (await callback()).headers.get("location"),
    site + "/?invite=test_invite#",
  );
  assert.deepEqual((await call("session")).user, {
    id: user.id,
    name: "Test",
    email,
  });
  store.delete("__Host-syncroom-access");
  await Promise.all([call("session"), call("session")]);
  assert.equal(refreshes, 1);
  await call("logout");
  assert.equal(store.size, 0);
  // Both signup confirmation and Google callbacks require a verified email,
  // regardless of whether the identity provider supplied tokens.
  const verifiedAt = user.email_confirmed_at;
  user.email_confirmed_at = null;
  await call("signup", "/?room=draft");
  const deniedEmail = await callback();
  assert.equal(
    deniedEmail.headers.get("location"),
    site + "/?room=draft&authError=callback#",
  );
  assert.equal((await call("session")).user, null);
  const deniedGoogle = new URL(
    (await call("google", "/?invite=private_link&access_token=test")).url,
  );
  assert.doesNotMatch(
    deniedGoogle.href,
    /private_link|access_token|mock-access|mock-refresh/,
  );
  challenge = deniedGoogle.searchParams.get("code_challenge");
  const denial = await callback();
  assert.equal(
    denial.headers.get("location"),
    site + "/?invite=private_link&authError=callback#",
  );
  assert.equal(denial.headers.get("referrer-policy"), "no-referrer");
  assert.match(denial.headers.get("cache-control"), /no-store/);
  assert.equal((await call("session")).user, null);
  assert.ok(
    !store.has("__Host-syncroom-access") &&
      !store.has("__Host-syncroom-refresh"),
  );
  user.email_confirmed_at = verifiedAt;
  const google = new URL((await call("google", "//invalid.example.org/")).url);
  assert.equal(google.searchParams.get("provider"), "google");
  assert.equal(
    google.searchParams.get("redirect_to"),
    site + "/api/auth/callback",
  );
  challenge = google.searchParams.get("code_challenge");
  assert.equal((await callback()).headers.get("location"), site + "/#");
  assert.equal(
    (await callback()).headers.get("location"),
    site + "/?authError=callback#",
  );
  await call("logout");
  await call("google", "/?invite=older_invitation");
  await assert.rejects(call("login"), (e) => e.status === 403);
  assert.ok(store.has("__Host-syncroom-pkce"));
  confirmed = true;
  assert.deepEqual(await call("login"), {
    backend: "supabase",
    user: { id: user.id, name: "Test", email },
  });
  assert.ok(!store.has("__Host-syncroom-pkce"));
  assert.ok(!store.has("__Host-syncroom-return"));
  const previous = exchanges;
  assert.equal(
    (await callback()).headers.get("location"),
    site + "/?authError=callback#",
  );
  assert.equal(exchanges, previous);
  assert.equal((await call("session")).user.id, user.id);
  user.email_confirmed_at = null;
  assert.equal((await call("session")).user, null);
  assert.equal(store.size, 0);
  user.email_confirmed_at = verifiedAt;
  for (const path of ["/auth/v1/user", "/auth/v1/logout"]) {
    await call("login");
    await call("google", "/?room=draft");
    failingEndpoint = path;
    assert.deepEqual(await call("logout"), {
      backend: "supabase",
      user: null,
      revocationUnconfirmed: true,
    });
    failingEndpoint = undefined;
    assert.equal(store.size, 0);
    assert.equal((await call("session")).user, null);
  }
  await call("login");
  store.delete("__Host-syncroom-access");
  user.email_confirmed_at = null;
  assert.equal((await call("session")).user, null);
  assert.equal(store.size, 0);
  user.email_confirmed_at = verifiedAt;
  await t.test(
    "recovery uses a separate PKCE-bound reset cookie and no room session",
    async () => {
      const action = async (fields, origin = site) =>
        (await hostedAuth({ headers: new Headers({ origin }) }, fields)).json();
      const recover = {
        action: "recover",
        email,
        next: "/?invite=private_link",
      };
      const reset = {
        action: "resetPassword",
        password: "replacement-password",
      };
      const status = (code) => (error) =>
        error instanceof HostedAuthError && error.status === code;
      await assert.rejects(
        action(recover, "https://other.example.org"),
        status(403),
      );
      await assert.rejects(
        action({ ...recover, email: "invalid" }),
        status(400),
      );
      assert.equal(recoveryRequests, 0);
      await call("login");
      await assert.rejects(action(reset), status(401));
      await call("logout");
      const missing = await action({ ...recover, email: "absent@example.org" });
      assert.deepEqual(await action(recover), missing);
      assert.deepEqual(missing, { backend: "supabase", user: null });
      assert.equal(recoveryRequests, 2);
      await assert.rejects(action(reset), status(401));
      assert.equal((await callback()).headers.get("location"), site + "/#");
      assert.deepEqual([...store.keys()], ["__Host-syncroom-recovery"]);
      assert.equal(await hostedSession({}), null);
      // A stale in-flight refresh cannot authorize rooms or files during reset.
      const beforeRefresh = refreshes;
      store.set("__Host-syncroom-access", { value: result.access_token });
      store.set("__Host-syncroom-refresh", { value: result.refresh_token });
      assert.equal(await hostedSession({}), null);
      assert.deepEqual([...store.keys()], ["__Host-syncroom-recovery"]);
      store.set("__Host-syncroom-refresh", { value: result.refresh_token });
      assert.equal(await hostedSession({}), null);
      assert.equal(refreshes, beforeRefresh);
      store.set("__Host-syncroom-access", { value: result.access_token });
      assert.deepEqual(await call("session"), {
        backend: "supabase",
        user: null,
        recovery: true,
      });
      assert.deepEqual([...store.keys()], ["__Host-syncroom-recovery"]);
      await assert.rejects(
        action(reset, "https://other.example.org"),
        status(403),
      );
      await assert.rejects(
        action({ ...reset, password: "short" }),
        status(400),
      );
      assert.equal(updates, 0);
      resetStatus = 422;
      await assert.rejects(action(reset), status(400));
      assert.equal((await call("session")).recovery, true);
      resetStatus = 200;
      store.set("__Host-syncroom-refresh", { value: result.refresh_token });
      assert.deepEqual(await action(reset), {
        backend: "supabase",
        user: null,
      });
      assert.equal(store.size, 0);
      await assert.rejects(action(reset), status(401));
      assert.equal(updates, 2);
      assert.equal(
        (await callback()).headers.get("location"),
        site + "/?authError=callback#",
      );
      await action(recover);
      await callback();
      resetStatus = 401;
      await assert.rejects(action(reset), status(401));
      assert.equal(store.size, 0);
      await action(recover);
      await callback();
      await call("logout");
      await assert.rejects(action(reset), status(401));
      assert.equal(store.size, 0);
    },
  );
});
