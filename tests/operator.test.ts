import assert from "node:assert/strict";
import { test } from "node:test";
import { contactLink, noticesAvailable, operator } from "../lib/operator";

const facts = {
  SYNCROOM_OPERATOR_NAME: "Operator",
  SYNCROOM_OPERATOR_CONTACT: "privacy@example.org",
  SYNCROOM_OPERATOR_HOSTING: "Hosting",
  SYNCROOM_OPERATOR_RETENTION: "Retention",
  SYNCROOM_OPERATOR_DELETION: "Deletion",
};

test("a notice needs every operator fact and a usable contact", () => {
  assert.ok(operator(facts));
  for (const key of Object.keys(facts))
    for (const value of [undefined, "", "  "])
      assert.equal(operator({ ...facts, [key]: value }), null, key);
  for (const contact of ["me", "http://example.org", "javascript:alert(1)"])
    assert.equal(
      operator({ ...facts, SYNCROOM_OPERATOR_CONTACT: contact }),
      null,
      contact,
    );
  const page = operator({
    ...facts,
    SYNCROOM_OPERATOR_CONTACT: "https://example.org/privacy",
  });
  assert.ok(page);
  assert.equal(contactLink(page), "https://example.org/privacy");
});

test("only the public host waits for them", () => {
  assert.equal(noticesAvailable({}), true);
  assert.equal(noticesAvailable({ VERCEL: "1" }), false);
  assert.equal(noticesAvailable({ VERCEL: "1", ...facts }), true);
});
