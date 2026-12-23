import assert from "node:assert/strict";
import test from "node:test";
import { mailConfiguration, sendInvitation } from "../lib/hosted/mail.ts";

test("mail requires explicit, secure opt-in and does not read legacy credentials", () => {
  delete process.env.SYNCROOM_INVITE_EMAIL;
  process.env.RESEND_API_KEY = "legacy-test";
  assert.equal(mailConfiguration("https://example.invalid"), null);
  process.env.SYNCROOM_INVITE_EMAIL = "resend";
  process.env.SYNCROOM_RESEND_FROM = "test@example.invalid";
  delete process.env.SYNCROOM_RESEND_API_KEY;
  assert.equal(mailConfiguration("https://example.invalid"), null);
  process.env.SYNCROOM_RESEND_API_KEY = "fixture";
  assert.equal(mailConfiguration("http://127.0.0.1:3000"), null);
  assert.equal(mailConfiguration("https://example.invalid").key, "fixture");
});

test("single-recipient canonical link, stable idempotency, rejection and ambiguous delivery", async () => {
  const token = "a".repeat(64),
    recipient = "invited@example.invalid";
  const config = {
    from: "test@example.invalid",
    key: "fixture",
    site: "https://site.invalid",
  };
  const calls = [];
  const provider = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ id: "local" });
  };
  for (const invalid of [
    "bad\nuser@example.org",
    "a,b@example.org",
    "two@example.org;test@example.org",
  ]) {
    assert.equal(
      await sendInvitation(config, invalid, token, provider),
      "rejected",
    );
  }
  assert.equal(calls.length, 0);
  for (let i = 0; i < 2; i++)
    assert.equal(
      await sendInvitation(config, recipient, token, provider),
      "accepted",
    );
  const { url, init } = calls[0];
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.redirect, "error");
  assert.equal(
    init.headers["Idempotency-Key"],
    calls[1].init.headers["Idempotency-Key"],
  );
  assert.ok(!init.headers["Idempotency-Key"].includes(token));
  const payload = JSON.parse(init.body);
  assert.deepEqual(payload.to, [recipient]);
  assert.ok(payload.text.includes(config.site + "/?invite=" + token));
  assert.equal(payload.html, undefined);
  for (const [code, result] of [
    [422, "rejected"],
    [503, "unknown"],
    [408, "unknown"],
    [200, "unknown"],
  ]) {
    assert.equal(
      await sendInvitation(config, recipient, token, async () =>
        Response.json({}, { status: code }),
      ),
      result,
    );
  }
  let attempts = 0;
  assert.equal(
    await sendInvitation(config, recipient, token, async () => {
      attempts++;
      throw Error("dropped");
    }),
    "unknown",
  );
  assert.equal(attempts, 1);
});
