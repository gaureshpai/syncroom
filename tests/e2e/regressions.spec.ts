import { expect, type Page, test } from "@playwright/test";
import { backend, signIn } from "./backend";
import * as Y from "yjs";

async function createRoom(page: Page) {
  await page.getByLabel("Room name").fill("Regression notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
}
async function joinRoom(page: Page, id: string, password: string) {
  await page.getByRole("button", { name: "Join a room", exact: true }).click();
  await page.getByLabel("Room code").fill(id);
  await page.getByLabel("Room password").fill(password);
  await page.getByRole("button", { name: "Join private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
}

test("saved indicator survives an unchanged scheduled persistence poll", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page, "alice@example.com");
  await createRoom(page);
  await page.getByLabel("Document content").fill("Durably saved, unchanged");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const writes = db.failures.startedWrites;
  const poll = await page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/rest/v1/yjs_updates",
    { timeout: 15000 },
  );
  await poll.finished();
  // Let the response body and React state update render before checking the badge.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Durably saved, unchanged",
  );
  expect(db.failures.startedWrites).toBe(writes);
});

test("password recovery completes once and a reload returns to the lobby", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.context().addCookies([
    {
      name: "syncroom-auth-code-verifier",
      value: `base64-${Buffer.from(JSON.stringify("test-recovery-verifier")).toString("base64url")}`,
      url: "http://127.0.0.1:3100",
    },
  ]);
  await page.goto("/?type=recovery&code=valid-recovery-code");
  await expect(
    page.getByRole("heading", { name: "Choose a new password" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.getByLabel("New password").fill("replacement-password123");
  await page.getByLabel("New password").press("Enter");
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  expect(db.failures.passwordUpdates).toBe(1);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  await expect(page.getByLabel("New password")).toHaveCount(0);
});

test("signout waits for an in-flight durable save before clearing the session", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayWrite = () => gate;
  const before = db.failures.startedWrites;
  await page
    .getByLabel("Document content")
    .fill("Keep this change before logout");
  await page
    .getByRole("button", { name: "Sign out", exact: true })
    .first()
    .click();
  await expect.poll(() => db.failures.startedWrites).toBeGreaterThan(before);
  expect(db.failures.logoutRequests).toBe(0);
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Keep this change before logout",
  );
  release();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  expect(db.failures.logoutRequests).toBe(1);
  expect(db.updates.length).toBeGreaterThan(0);
});

test("failed save blocks signout and a successful retry preserves the document", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  db.failures.writes = 100;
  await page
    .getByLabel("Document content")
    .fill("Unsaved changes must survive");
  await page
    .getByRole("button", { name: "Sign out", exact: true })
    .first()
    .click();
  await expect(page.locator("p[role=alert]")).toContainText(
    "Retry before signing out",
  );
  expect(db.failures.logoutRequests).toBe(0);
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Unsaved changes must survive",
  );
  db.failures.writes = 0;
  await page
    .getByRole("button", { name: "Sign out", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await signIn(page);
  const [id, room] = [...db.rooms][0];
  await joinRoom(page, id, room.password);
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Unsaved changes must survive",
  );
});

test("a fresh browser hydrates acknowledged edits without the original realtime peer", async ({
  browser,
}) => {
  const db = backend();
  const original = await browser.newContext();
  const fresh = await browser.newContext();
  try {
    const a = await original.newPage();
    await db.attach(a);
    await signIn(a);
    await createRoom(a);
    await a
      .getByLabel("Document content")
      .fill("Durable note with emoji 😀 and\na second line");
    await expect(
      a.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    const [id, room] = [...db.rooms][0];
    await original.close();
    const b = await fresh.newPage();
    await db.attach(b);
    await signIn(b, "bob@example.com");
    await joinRoom(b, id, room.password);
    await expect(b.getByLabel("Document content")).toHaveValue(
      "Durable note with emoji 😀 and\na second line",
    );
    await b.reload();
    await joinRoom(b, id, room.password);
    await expect(b.getByLabel("Document content")).toHaveValue(
      "Durable note with emoji 😀 and\na second line",
    );
  } finally {
    await original.close();
    await fresh.close();
  }
});

test("mobile keyboard editing and selection formatting preserve surrounding text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const db = backend();
  await db.attach(page);
  await page.goto("/");
  await page
    .getByLabel("Email address", { exact: true })
    .fill("alice@example.com");
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByLabel("Password", { exact: true }).press("Enter");
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  await createRoom(page);
  const title = page.getByLabel("Project name");
  await title.fill("Keyboard rename");
  await title.press("Enter");
  await expect.poll(() => db.failures.startedRenames).toBe(1);
  const editor = page.getByLabel("Document content");
  await editor.fill("alpha beta gamma");
  await editor.evaluate((element: HTMLTextAreaElement) => {
    element.focus();
    element.setSelectionRange(6, 10);
  });
  await page.getByTitle("Bold marker", { exact: true }).click();
  await expect(editor).toHaveValue("alpha **beta** gamma");
  await expect(page.getByText("3 words", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Share room", exact: false }).click();
  await expect(
    page.getByRole("dialog", { name: "Share room access" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("invitation delivery reports partial failure and releases the form for retry", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  const sent: string[] = [];
  let rejectBob = true;
  await page.route("**/api/invites/email", async (route) => {
    const email = route.request().postDataJSON().email as string;
    sent.push(email);
    await route.fulfill({
      status: email === "bob@example.com" && rejectBob ? 502 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        email === "bob@example.com" && rejectBob
          ? {
              error:
                "Delivery status is unknown. Check with the recipient before retrying.",
            }
          : { sent: true },
      ),
    });
  });
  await page.getByRole("button", { name: "Room access", exact: true }).click();
  await page
    .getByLabel("Add people")
    .fill("alice@example.com, bob@example.com, alice@example.com");
  await page.getByRole("button", { name: "Send invites", exact: true }).click();
  await expect(page.getByText(/1 sent\. bob@example.com:/)).toContainText(
    "Delivery status is unknown",
  );
  expect(sent).toEqual(["alice@example.com", "bob@example.com"]);
  await expect(
    page.getByRole("button", { name: "Send invites", exact: true }),
  ).toBeEnabled();
  rejectBob = false;
  await page.getByLabel("Add people").fill("bob@example.com");
  await page.getByRole("button", { name: "Send invites", exact: true }).click();
  await expect(page.getByText("1 invite sent.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Add people")).toHaveValue("");
});

test("switching authenticated identity cannot retain the previous room or document", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await page.getByLabel("Document content").fill("Alice private workspace");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Sign out", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await signIn(page, "bob@example.com");
  await expect(page.getByLabel("Document content")).toHaveCount(0);
  await createRoom(page);
  await expect(page.getByLabel("Document content")).toHaveValue("");
  const ids = [...db.rooms.keys()];
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
});

test("successful password signin clears an expired callback error without reloading", async ({
  page,
}) => {
  const db = backend();
  db.failures.callbackExchanges = 1;
  await page.context().addCookies([
    {
      name: "syncroom-auth-code-verifier",
      value: `base64-${Buffer.from(JSON.stringify("test-code-verifier")).toString("base64url")}`,
      url: "http://127.0.0.1:3100",
    },
  ]);
  await db.attach(page);
  await page.goto("/?code=expired-authentication-code");
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(page.locator("p[role=alert]")).toContainText(
    "Authentication code expired",
  );
  await page
    .getByLabel("Email address", { exact: true })
    .fill("alice@example.com");
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  await expect(
    page.getByText("Authentication code expired", { exact: true }),
  ).toHaveCount(0);
});

test("a bare recovery marker cannot send an existing session into password recovery", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.goto("/?type=recovery");
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  await expect(page.getByLabel("New password")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  expect(db.failures.passwordUpdates).toBe(0);
});

test("footer reports durability only after acknowledgement through debounce, failure and retry", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await page.getByLabel("Document content").fill("Acknowledged baseline");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Yjs state persisted", { exact: false }),
  ).toBeVisible();
  let release: () => void = () => {};
  let releaseRetry: () => void = () => {};
  const firstWrite = new Promise<void>((resolve) => {
    release = resolve;
  });
  const retryWrite = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  db.failures.delayWrite = () => firstWrite;
  db.failures.writes = 100;
  const initialWrites = db.failures.startedWrites;
  await page
    .getByLabel("Document content")
    .fill("Not durable until the database acknowledges this edit");
  await expect(
    page.getByText("Yjs state persisted", { exact: false }),
  ).toHaveCount(0);
  await expect
    .poll(() => db.failures.startedWrites)
    .toBeGreaterThan(initialWrites);
  await expect(
    page.getByText("Yjs state persisted", { exact: false }),
  ).toHaveCount(0);
  release();
  await expect(
    page.getByText("Persistence unavailable", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Yjs state persisted", { exact: false }),
  ).toHaveCount(0);
  db.failures.writes = 0;
  db.failures.delayWrite = () => retryWrite;
  const failedWrites = db.failures.startedWrites;
  await expect
    .poll(() => db.failures.startedWrites)
    .toBeGreaterThan(failedWrites);
  await expect(
    page.getByText("Yjs state persisted", { exact: false }),
  ).toHaveCount(0);
  releaseRetry();
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Yjs state persisted", { exact: false }),
  ).toBeVisible();
});

test("oversized pastes preserve acknowledged text and allow a subsequent save", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  const [id, room] = [...db.rooms.entries()][0];
  const editor = page.getByLabel("Document content");
  await editor.fill("Keep this acknowledged text");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const writes = db.failures.startedWrites;
  await editor.fill("😀".repeat(400000));
  await expect(
    page.getByRole("alert").filter({ hasText: "256 KiB document limit" }),
  ).toBeVisible();
  await expect(editor).toHaveValue("Keep this acknowledged text");
  await expect(editor).toBeEnabled();
  expect(db.failures.startedWrites).toBe(writes);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await editor.fill("A smaller replacement saves successfully 😀");
  await expect(
    page.getByRole("alert").filter({ hasText: "256 KiB document limit" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await joinRoom(page, id, room.password);
  await expect(page.getByLabel("Document content")).toHaveValue(
    "A smaller replacement saves successfully 😀",
  );
});

test("peer updates cannot unlock editing after a failed durable append", async ({
  browser,
}) => {
  const db = backend();
  const left = await browser.newContext();
  const right = await browser.newContext();
  let releaseWrites: () => void = () => {};
  const queuedWrites = new Promise<void>((resolve) => {
    releaseWrites = resolve;
  });
  try {
    const a = await left.newPage();
    const b = await right.newPage();
    await db.attach(a);
    await db.attach(b);
    await signIn(a);
    await createRoom(a);
    const [id, room] = [...db.rooms][0];
    const aliceEditor = a.getByLabel("Document content");
    await aliceEditor.fill("Acknowledged baseline");
    await expect(
      a.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    await signIn(b, "bob@example.com");
    await joinRoom(b, id, room.password);
    const bobEditor = b.getByLabel("Document content");
    await expect(bobEditor).toHaveValue("Acknowledged baseline");
    // Hydration verifies readable state, not a write acknowledged by Bob.
    await expect(bobEditor).toBeEnabled();

    db.failures.writes = 100;
    let firstWrite = true;
    db.failures.delayWrite = () => {
      if (firstWrite) {
        firstWrite = false;
        return Promise.resolve();
      }
      return queuedWrites;
    };
    const durableRows = db.updates.length;
    await aliceEditor.fill("Alice pending edit");
    // Flush Alice immediately; hold subsequent writes to keep Bob able to
    // broadcast while the first failed append remains unresolved.
    await a
      .getByRole("button", { name: "Sign out", exact: true })
      .first()
      .click();
    await expect(
      a.getByText("Persistence unavailable", { exact: true }),
    ).toBeVisible();
    await expect(aliceEditor).toBeDisabled();
    // Bob has not written during the outage, so his editor can still send an update.
    // Alice must accept that broadcast without treating it as database recovery.
    await expect(bobEditor).toHaveValue("Alice pending edit");
    await bobEditor.fill("Alice pending edit; Bob broadcasts during outage");
    await expect(aliceEditor).toHaveValue(
      "Alice pending edit; Bob broadcasts during outage",
    );
    await expect(aliceEditor).toBeDisabled();
    await expect(
      a.getByText("Persistence unavailable", { exact: true }),
    ).toBeVisible();
    await expect(a.getByText("Saved in Supabase", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      a.getByText("Yjs state persisted", { exact: false }),
    ).toHaveCount(0);
    expect(db.updates.length).toBe(durableRows);

    db.failures.writes = 0;
    releaseWrites();
    await expect(a.getByText("Saved in Supabase", { exact: true })).toBeVisible(
      { timeout: 15000 },
    );
    await expect(aliceEditor).toBeEnabled();
    await expect(b.getByText("Saved in Supabase", { exact: true })).toBeVisible(
      { timeout: 15000 },
    );
    await right.close();
    await a.reload();
    await joinRoom(a, id, room.password);
    await expect(a.getByLabel("Document content")).toHaveValue(
      "Alice pending edit; Bob broadcasts during outage",
    );
  } finally {
    releaseWrites();
    await left.close();
    await right.close();
  }
});

test("readable room data stays locked until the trusted append path is ready", async ({
  page,
}) => {
  const db = backend();
  db.failures.readinessAvailable = false;
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Write readiness");
  await page.getByRole("button", { name: "Create private room" }).click();
  const editor = page.getByLabel("Document content");
  await expect(editor).toBeVisible();
  await expect.poll(() => db.failures.readinessRequests).toBeGreaterThan(0);
  await expect(editor).toBeDisabled();
  expect(db.failures.startedWrites).toBe(0);
  expect(db.updates.length).toBe(0);
  db.failures.readinessAvailable = true;
  await expect(editor).toBeEnabled({ timeout: 15000 });
  await editor.fill("Writes verified before editing");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const [id, room] = [...db.rooms.entries()][0];
  await page.reload();
  await joinRoom(page, id, room.password);
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Writes verified before editing",
  );
});

test("malformed durable room metadata cannot crash the UI and a valid rename recovers", async ({
  page,
}) => {
  const db = backend();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  const [id, room] = [...db.rooms][0];
  await page.getByLabel("Document content").fill("Keep the document usable");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const remote = new Y.Doc();
  for (const update of db.updates.filter((row) => row.room === id))
    Y.applyUpdate(remote, Buffer.from(update.state, "base64"));
  const vector = Y.encodeStateVector(remote);
  remote.getMap("metadata").set("title", { unexpected: ["remote object"] });
  db.updates.push({
    sequence: db.updates.length + 1,
    state: Buffer.from(Y.encodeStateAsUpdate(remote, vector)).toString(
      "base64",
    ),
    room: id,
    id: crypto.randomUUID(),
  });
  remote.destroy();
  const poll = await page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/rest/v1/yjs_updates",
    { timeout: 15000 },
  );
  await poll.finished();
  await expect(page.getByLabel("Project name")).toHaveValue("Regression notes");
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Keep the document usable",
  );
  await expect(page.getByLabel("Document content")).toBeEnabled();
  await page.reload();
  await joinRoom(page, id, room.password);
  await expect(page.getByLabel("Project name")).toHaveValue("Regression notes");
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Keep the document usable",
  );
  await page
    .getByLabel("Project name")
    .fill("Valid rename after malformed metadata");
  await page.getByLabel("Project name").press("Enter");
  await expect
    .poll(() => db.rooms.get(id)?.title)
    .toBe("Valid rename after malformed metadata");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await joinRoom(page, id, room.password);
  await expect(page.getByLabel("Project name")).toHaveValue(
    "Valid rename after malformed metadata",
  );
  expect(errors).toEqual([]);
});

test("brand navigation waits for document and rename acknowledgement without signing out", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const [id, room] = [...db.rooms][0];
  let releaseWrite: () => void = () => {};
  let releaseRename: () => void = () => {};
  const write = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  const rename = new Promise<void>((resolve) => {
    releaseRename = resolve;
  });
  db.failures.delayWrite = () => write;
  db.failures.delayRename = () => rename;
  try {
    await page
      .getByLabel("Document content")
      .fill("Saved before leaving through the brand");
    await page.getByLabel("Project name").fill("Rename before leaving");
    // Clicking the brand also blurs the title, queuing its rename.
    await page.locator("a.brand").click();
    await expect.poll(() => db.failures.startedWrites).toBeGreaterThan(0);
    await expect.poll(() => db.failures.startedRenames).toBe(1);
    await expect(page.getByLabel("Document content")).toHaveValue(
      "Saved before leaving through the brand",
    );
    await expect(page.getByLabel("Document content")).toBeDisabled();
    releaseWrite();
    await expect(
      page.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Document content")).toBeVisible();
    releaseRename();
    await expect(
      page.getByRole("button", { name: "Create private room" }),
    ).toBeVisible();
    expect(db.failures.logoutRequests).toBe(0);
    await joinRoom(page, id, room.password);
    await expect(page.getByLabel("Document content")).toHaveValue(
      "Saved before leaving through the brand",
    );
    await expect(page.getByLabel("Project name")).toHaveValue(
      "Rename before leaving",
    );
  } finally {
    releaseWrite();
    releaseRename();
  }
});

test("brand navigation stays in the room after a failed save and supports an acknowledged retry", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const [id, room] = [...db.rooms][0];
  db.failures.writes = 100;
  await page
    .getByLabel("Document content")
    .fill("Keep unsaved text when leaving fails");
  await page.locator("a.brand").click();
  await expect(page.locator("p[role=alert]")).toContainText(
    "Retry before leaving the room",
  );
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Keep unsaved text when leaving fails",
  );
  await expect(page.locator("a.brand")).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  expect(db.failures.logoutRequests).toBe(0);
  db.failures.writes = 0;
  await page.locator("a.brand").click();
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  await joinRoom(page, id, room.password);
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Keep unsaved text when leaving fails",
  );
  expect(db.failures.logoutRequests).toBe(0);
});

test("a failed rename blocks brand navigation until its retry is recorded", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const [id, room] = [...db.rooms][0];
  db.failures.renames = 1;
  await page.getByLabel("Project name").fill("Retry this room title");
  await page.locator("a.brand").click();
  await expect(page.locator("p[role=alert]")).toContainText(
    "Retry the rename before leaving the room",
  );
  await expect(page.getByLabel("Project name")).toBeEnabled();
  await page.getByLabel("Project name").press("Enter");
  await expect
    .poll(() => db.rooms.get(id)?.title)
    .toBe("Retry this room title");
  await page.locator("a.brand").click();
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  await joinRoom(page, id, room.password);
  await expect(page.getByLabel("Project name")).toHaveValue(
    "Retry this room title",
  );
  expect(db.failures.logoutRequests).toBe(0);
});

test("brand navigation rechecks peer updates received while a rename is pending", async ({
  browser,
}) => {
  const db = backend();
  const left = await browser.newContext();
  const right = await browser.newContext();
  let releaseRename: () => void = () => {};
  const rename = new Promise<void>((resolve) => {
    releaseRename = resolve;
  });
  try {
    const a = await left.newPage();
    const b = await right.newPage();
    await db.attach(a);
    await db.attach(b);
    await signIn(a);
    await createRoom(a);
    const [id, room] = [...db.rooms][0];
    await a.getByLabel("Document content").fill("Initial durable text");
    await expect(
      a.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    await signIn(b, "bob@example.com");
    await joinRoom(b, id, room.password);
    await expect(b.getByLabel("Document content")).toHaveValue(
      "Initial durable text",
    );
    await expect(b.getByLabel("Document content")).toBeEnabled();
    db.failures.delayRename = () => rename;
    await a.getByLabel("Project name").fill("Delayed rename");
    await a.locator("a.brand").click();
    await expect.poll(() => db.failures.startedRenames).toBe(1);
    // The first flush has completed, but the leave action is waiting for SQL.
    await expect(
      a.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    await expect(a.getByLabel("Document content")).toBeDisabled();
    db.failures.writes = 100;
    await b
      .getByLabel("Document content")
      .fill("Peer edit received during the delayed rename");
    await expect(a.getByLabel("Document content")).toHaveValue(
      "Peer edit received during the delayed rename",
    );
    releaseRename();
    await expect(a.locator("p[role=alert]")).toContainText(
      "Retry before leaving the room",
    );
    await expect(a.getByLabel("Document content")).toHaveValue(
      "Peer edit received during the delayed rename",
    );
    expect(db.failures.logoutRequests).toBe(0);
    db.failures.writes = 0;
    await a.locator("a.brand").click();
    await expect(
      a.getByRole("button", { name: "Create private room" }),
    ).toBeVisible();
    await right.close();
    await a.reload();
    await joinRoom(a, id, room.password);
    await expect(a.getByLabel("Document content")).toHaveValue(
      "Peer edit received during the delayed rename",
    );
    await expect(a.getByLabel("Project name")).toHaveValue("Delayed rename");
  } finally {
    releaseRename();
    await left.close();
    await right.close();
  }
});

test("modified brand activation opens another tab without leaving the current room", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const editor = page.getByLabel("Document content");
  await editor.fill("Keep this room open on modified navigation");
  // Native modified-click tabs may have no opener and emit a context page
  // event instead of the source page's popup event.
  const opened = page.context().waitForEvent("page");
  await page.locator("a.brand").click({ modifiers: ["Control"] });
  const popup = await opened;
  try {
    await expect(editor).toHaveValue(
      "Keep this room open on modified navigation",
    );
    await expect(editor).toBeEnabled();
    await expect(page.locator("a.brand")).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    expect(db.failures.logoutRequests).toBe(0);
    await expect.poll(() => new URL(popup.url()).pathname).toBe("/");
  } finally {
    await popup.close();
  }
});

for (const action of ["brand", "signout"] as const) {
  test(`immediate ${action} leave records the latest debounced edit activity`, async ({
    page,
  }) => {
    const db = backend();
    await db.attach(page);
    await signIn(page);
    await createRoom(page);
    await expect(
      page.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    // Hold the debounce clock: leaving must explicitly drain the pending event.
    await page.clock.install();
    await page.clock.pauseAt(Date.now());
    await page.getByLabel("Document content").fill("older text");
    await page.getByLabel("Document content").fill("latest text has four");
    expect(db.editEvents).toEqual([]);
    if (action === "brand") await page.locator("a.brand").click();
    else await page.getByLabel("Sign out", { exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: action === "brand" ? "Create private room" : "Sign in",
        exact: true,
      }),
    ).toBeVisible();
    expect(db.editEvents).toEqual([
      { room: [...db.rooms.keys()][0], words: "4" },
    ]);
    expect(db.failures.startedEditEvents).toBe(1);
    expect(db.failures.logoutRequests).toBe(action === "brand" ? 0 : 1);
  });
}

test("failed edit activity blocks room leave and retry records one acknowledged event", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(Date.now());
  db.failures.editEvents = 1;
  await page.getByLabel("Document content").fill("Activity needs a retry");
  await page.locator("a.brand").click();
  await expect(page.locator("p[role=alert]")).toContainText(
    "Edit activity could not be recorded. Retry before leaving the room.",
  );
  await expect(page.getByLabel("Document content")).toHaveValue(
    "Activity needs a retry",
  );
  expect(db.editEvents).toEqual([]);
  expect(db.failures.logoutRequests).toBe(0);
  await page.locator("a.brand").click();
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  expect(db.editEvents).toEqual([
    { room: [...db.rooms.keys()][0], words: "4" },
  ]);
  expect(db.failures.startedEditEvents).toBe(2);
});

test("room leave awaits an in-flight edit event without appending it twice", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayEditEvent = () => gate;
  try {
    await page.getByLabel("Document content").fill("One in-flight edit event");
    await expect.poll(() => db.failures.startedEditEvents).toBe(1);
    await page.locator("a.brand").click();
    await expect(page.getByLabel("Document content")).toBeDisabled();
    expect(db.editEvents).toEqual([]);
    expect(db.failures.startedEditEvents).toBe(1);
    release();
    await expect(
      page.getByRole("button", { name: "Create private room" }),
    ).toBeVisible();
    expect(db.editEvents).toEqual([
      { room: [...db.rooms.keys()][0], words: "4" },
    ]);
    expect(db.failures.startedEditEvents).toBe(1);
  } finally {
    release();
  }
});

for (const failSecond of [false, true]) {
  test(`room leave waits for a newer activity request started by another drainer${failSecond ? " and preserves its failed retry" : ""}`, async ({
    page,
  }) => {
    const db = backend();
    await db.attach(page);
    await signIn(page);
    await createRoom(page);
    await expect(
      page.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    let releaseFirst: () => void = () => {};
    let releaseSecond: () => void = () => {};
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    db.failures.delayEditEvent = () =>
      db.failures.startedEditEvents === 1 ? first : second;
    try {
      await page.getByLabel("Document content").fill("First event");
      await expect.poll(() => db.failures.startedEditEvents).toBe(1);
      await page
        .getByLabel("Document content")
        .fill("The newer event has six words");
      await page.locator("a.brand").click();
      await expect(page.getByLabel("Document content")).toBeDisabled();
      await expect(
        page.getByText("Saved in Supabase", { exact: true }),
      ).toBeVisible();
      releaseFirst();
      await expect.poll(() => db.failures.startedEditEvents).toBe(2);
      await expect(page.getByLabel("Document content")).toHaveValue(
        "The newer event has six words",
      );
      await expect(page.getByLabel("Document content")).toBeDisabled();
      expect(db.editEvents).toEqual([
        { room: [...db.rooms.keys()][0], words: "2" },
      ]);
      if (failSecond) db.failures.editEvents = 1;
      releaseSecond();
      if (failSecond) {
        await expect(page.locator("p[role=alert]")).toContainText(
          "Edit activity could not be recorded. Retry before leaving the room.",
        );
        await expect(page.getByLabel("Document content")).toHaveValue(
          "The newer event has six words",
        );
        expect(db.editEvents).toHaveLength(1);
        await page.locator("a.brand").click();
      }
      await expect(
        page.getByRole("button", { name: "Create private room" }),
      ).toBeVisible();
      expect(db.editEvents).toEqual([
        { room: [...db.rooms.keys()][0], words: "2" },
        { room: [...db.rooms.keys()][0], words: "6" },
      ]);
      expect(db.failures.startedEditEvents).toBe(failSecond ? 3 : 2);
      expect(db.failures.logoutRequests).toBe(0);
    } finally {
      releaseFirst();
      releaseSecond();
    }
  });
}

test("a failed older activity request cannot strand a newer debounced edit", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(Date.now());
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayEditEvent = () =>
    db.failures.startedEditEvents === 1 ? gate : Promise.resolve();
  db.failures.editEvents = 1;
  try {
    await page.getByLabel("Document content").fill("Older event");
    await page.clock.fastForward(901);
    await expect.poll(() => db.failures.startedEditEvents).toBe(1);
    await page
      .getByLabel("Document content")
      .fill("The newer event has six words");
    // Fire B's debounce while A is still pending. Both drainers now await A.
    await page.clock.fastForward(901);
    expect(db.failures.startedEditEvents).toBe(1);
    release();
    await expect
      .poll(() => db.editEvents)
      .toEqual([{ room: [...db.rooms.keys()][0], words: "6" }]);
    expect(db.failures.startedEditEvents).toBe(2);
    await expect(page.getByLabel("Document content")).toHaveValue(
      "The newer event has six words",
    );
    await expect(page.getByLabel("Document content")).toBeEnabled();
    await expect(page.locator("p[role=alert]")).toHaveCount(0);
    expect(db.failures.logoutRequests).toBe(0);
  } finally {
    release();
  }
});

test("the architecture guide describes trusted appends without interrupting durable edits", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  const probes = db.failures.readinessRequests;
  const writes = db.failures.startedWrites;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayWrite = () => gate;
  try {
    await page
      .getByLabel("Document content")
      .fill("Edits survive opening the architecture guide");
    await page
      .getByRole("button", { name: "Learn the stack", exact: true })
      .click();
    const guide = page.getByRole("dialog", {
      name: "What happens when you type",
    });
    await expect(guide).toBeVisible();
    await expect(guide).toContainText("authenticated updates endpoint");
    await expect(guide).toContainText("yjs_updates");
    await expect(guide).toContainText("read-only legacy seeds");
    await expect(guide).not.toContainText("SupabasePersistence upserts");
    await expect.poll(() => db.failures.startedWrites).toBeGreaterThan(writes);
    release();
    await expect(
      page.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    await guide.getByRole("button", { name: "Back to document" }).click();
    await expect(guide).toHaveCount(0);
    await expect(page.getByLabel("Document content")).toHaveValue(
      "Edits survive opening the architecture guide",
    );
    expect(db.failures.readinessRequests).toBe(probes);
    const [id, room] = [...db.rooms.entries()][0];
    await page.reload();
    await joinRoom(page, id, room.password);
    await expect(page.getByLabel("Document content")).toHaveValue(
      "Edits survive opening the architecture guide",
    );
  } finally {
    release();
  }
});
