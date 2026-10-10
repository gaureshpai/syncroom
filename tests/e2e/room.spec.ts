import { expect, test } from "@playwright/test";
import { backend, signIn } from "./backend";

test("signed-out users cannot edit and retired/server APIs fail explicitly", async ({
  page,
  request,
}) => {
  await backend().attach(page);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Sign in before you start a room." }),
  ).toBeVisible();
  await expect(page.getByLabel("Document content")).toHaveCount(0);
  expect((await request.get("/api/rooms/abcdefgh")).status()).toBe(410);
  expect(
    (
      await request.put("/api/rooms/abcdefgh", {
        data: { content: "overwrite" },
      })
    ).status(),
  ).toBe(410);
  expect((await request.get("/api/health")).status()).toBe(503);
  expect(
    (await request.post("/api/invites/email", { data: {} })).status(),
  ).toBe(503);
});
test("create, edit, acknowledge save and recover from invalid invitation input", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Team notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  const editor = page.getByLabel("Document content");
  await expect(editor).toBeEnabled();
  await editor.fill("A shared note 😀");
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  expect(db.updates.length).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Room access", exact: true }).click();
  await page.getByLabel("Add people").fill("bad@");
  await page.getByRole("button", { name: "Send invites", exact: true }).click();
  await expect(
    page.getByText("Enter up to 20 valid email addresses."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Send invites", exact: true }),
  ).toBeEnabled();
});
test("wrong room password releases the form for a successful retry", async ({
  page,
}) => {
  const db = backend();
  db.rooms.set("abcdefgh", {
    title: "Notes",
    password: "password123",
    owner: "owner",
  });
  await db.attach(page);
  await signIn(page);
  await page.getByRole("button", { name: "Join a room", exact: true }).click();
  await page.getByLabel("Room code").fill("abcdefgh");
  await page.getByLabel("Room password").fill("wrong");
  await page.getByRole("button", { name: "Join private room" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("incorrect");
  await expect(
    page.getByRole("button", { name: "Join private room" }),
  ).toBeEnabled();
  await page.getByLabel("Room password").fill("password123");
  await page.getByRole("button", { name: "Join private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
});
test("two isolated browser sessions converge through the actual Yjs provider", async ({
  browser,
}) => {
  const db = backend();
  const left = await browser.newContext(),
    right = await browser.newContext();
  try {
    const a = await left.newPage(),
      b = await right.newPage();
    await db.attach(a);
    await db.attach(b);
    await signIn(a);
    await signIn(b, "bob@example.com");
    await a.getByLabel("Room name").fill("Shared");
    await a.getByRole("button", { name: "Create private room" }).click();
    await expect(a.getByLabel("Document content")).toBeEnabled();
    const [id, room] = [...db.rooms][0];
    await b.getByRole("button", { name: "Join a room", exact: true }).click();
    await b.getByLabel("Room code").fill(id);
    await b.getByLabel("Room password").fill(room.password);
    await b.getByRole("button", { name: "Join private room" }).click();
    await expect(b.getByLabel("Document content")).toBeEnabled();
    await a.getByLabel("Document content").fill("Alice writes");
    await expect(b.getByLabel("Document content")).toHaveValue("Alice writes");
    await b.getByLabel("Document content").fill("Alice writes; Bob adds");
    await expect(a.getByLabel("Document content")).toHaveValue(
      "Alice writes; Bob adds",
    );
    await expect(
      b.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
  } finally {
    await left.close();
    await right.close();
  }
});

test("a successful rename clears the previous failed rename alert", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
  db.failures.renames = 1;
  const title = page.getByLabel("Project name");
  await title.fill("First rename");
  await title.blur();
  await expect(page.locator("p[role=alert]")).toContainText(
    "Rename temporarily unavailable",
  );
  await title.focus();
  await title.blur();
  await expect(page.locator("p[role=alert]")).toHaveCount(0);
  expect([...db.rooms.values()][0].title).toBe("First rename");
  await title.fill("Second rename");
  await title.blur();
  await expect(page.locator("p[role=alert]")).toHaveCount(0);
});

test("a queued rename failure remains visible after an earlier rename succeeds", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayRename = () => gate;
  const title = page.getByLabel("Project name");
  await title.fill("First rename");
  await title.blur();
  await expect.poll(() => db.failures.startedRenames).toBe(1);
  db.failures.delayRename = undefined;
  db.failures.renames = 1;
  await title.fill("Second rename");
  await title.blur();
  const alert = page.locator("p[role=alert]");
  const olderResponse = page.waitForResponse(
    (response) =>
      response.url().includes("/rpc/record_room_event") &&
      response.request().postDataJSON().p_details?.title === "First rename",
  );
  const refreshed = page.waitForResponse((response) =>
    response.url().includes("/rpc/get_room_snapshot"),
  );
  release();
  await olderResponse;
  await refreshed;
  await expect(alert).toContainText("Rename temporarily unavailable");
});

test("rapid renames stay ordered through slow snapshot reads and survive rejoin", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayRename = () => gate;
  const title = page.getByLabel("Project name");
  await title.fill("First title");
  await title.blur();
  await expect.poll(() => db.failures.startedRenames).toBe(1);
  db.failures.delayRename = undefined;
  const first = page.waitForResponse(
    (r) =>
      r.url().includes("/rpc/record_room_event") &&
      r.request().postDataJSON().p_details?.title === "First title",
  );
  const second = page.waitForResponse(
    (r) =>
      r.url().includes("/rpc/record_room_event") &&
      r.request().postDataJSON().p_details?.title === "Latest title",
  );
  await title.fill("Latest title");
  await title.blur();
  const snapshot = page.waitForResponse((r) =>
    r.url().includes("/rpc/get_room_snapshot"),
  );
  await page.getByRole("button", { name: "Refresh room data" }).click();
  await snapshot;
  expect(db.failures.startedRenames).toBe(1);
  let releaseSnapshot: () => void = () => {};
  const slowSnapshot = new Promise<void>((resolve) => {
    releaseSnapshot = resolve;
  });
  db.failures.delaySnapshot = () => slowSnapshot;
  release();
  await Promise.all([first, second]);
  const [id, room] = [...db.rooms.entries()][0];
  expect(room.title).toBe("Latest title");
  db.failures.delaySnapshot = undefined;
  releaseSnapshot();
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Join a room", exact: true }).click();
  await page.getByLabel("Room code").fill(id);
  await page.getByLabel("Room password").fill(room.password);
  await page.getByRole("button", { name: "Join private room" }).click();
  await expect(page.getByLabel("Project name")).toHaveValue("Latest title");
});

test("a late rename success cannot clear a failed-save signout alert", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayRename = () => gate;
  await page.getByLabel("Project name").fill("Pending rename");
  await page.getByLabel("Project name").blur();
  await expect.poll(() => db.failures.startedRenames).toBe(1);
  db.failures.writes = 100;
  await page.getByLabel("Sign out", { exact: true }).click();
  const alert = page.locator("p[role=alert]");
  await expect(alert).toContainText("Changes could not be saved");
  const response = page.waitForResponse(
    (r) =>
      r.url().includes("/rpc/record_room_event") &&
      r.request().postDataJSON().p_details?.title === "Pending rename",
  );
  const snapshot = page.waitForResponse((r) =>
    r.url().includes("/rpc/get_room_snapshot"),
  );
  release();
  await response;
  await snapshot;
  await expect(alert).toContainText("Changes could not be saved");
  expect(db.failures.logoutRequests).toBe(0);
});

test("signout drains queued rename writes before clearing authentication", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.failures.delayRename = () => gate;
  const title = page.getByLabel("Project name");
  await title.fill("First title");
  await title.blur();
  await expect.poll(() => db.failures.startedRenames).toBe(1);
  db.failures.delayRename = undefined;
  await title.fill("Latest title");
  await title.blur();
  await page.getByLabel("Sign out", { exact: true }).click();
  await expect(title).toBeDisabled();
  await expect(page.getByLabel("Document content")).toBeDisabled();
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
  expect(db.failures.startedRenames).toBe(1);
  expect(db.failures.logoutRequests).toBe(0);
  release();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  expect(db.failures.startedRenames).toBe(2);
  expect(db.failures.logoutRequests).toBe(1);
  expect([...db.rooms.values()][0].title).toBe("Latest title");
});
