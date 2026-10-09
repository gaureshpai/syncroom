import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initials,
  displayName,
  makeCode,
} from "../features/rooms/presentation";

test("room presentation handles email identities and generates usable credentials", () => {
  assert.equal(initials("alice.smith@example.com"), "AS");
  assert.equal(displayName("alice_smith@example.com"), "alice smith");
  assert.match(makeCode(8), /^[a-z0-9]{8}$/);
  assert.match(makeCode(12), /^[a-z0-9]{12}$/);
});
