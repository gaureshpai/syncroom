import { expect, type Page, test } from "@playwright/test";
import { backend, signIn } from "./backend";

async function createRoom(page: Page) {
  await page.getByLabel("Room name").fill("Search notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
}

test("literal search navigates Unicode offsets, wraps, respects case and never edits", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  const editor = page.getByLabel("Document content");
  const text = "😀 Note note [x] NOTE\nend";
  await editor.fill(text);
  await editor.press("Control+f");
  const panel = page.getByRole("search", { name: "Find in document" });
  const query = panel.getByRole("searchbox", { name: "Find text" });
  await expect(query).toBeFocused();
  await query.fill("note");
  await expect(panel.getByRole("status")).toHaveText("1 of 3 matches");
  await expect
    .poll(() =>
      editor.evaluate((element: HTMLTextAreaElement) => element.selectionStart),
    )
    .toBe(text.indexOf("Note"));
  await query.press("Enter");
  await expect(panel.getByRole("status")).toHaveText("2 of 3 matches");
  await expect(query).toBeFocused();
  await expect
    .poll(() =>
      editor.evaluate((element: HTMLTextAreaElement) => element.selectionStart),
    )
    .toBe(text.indexOf("note"));
  await query.press("Shift+Enter");
  await query.press("Shift+Enter");
  await expect(panel.getByRole("status")).toHaveText("3 of 3 matches");
  await expect
    .poll(() =>
      editor.evaluate((element: HTMLTextAreaElement) => element.selectionStart),
    )
    .toBe(text.indexOf("NOTE"));
  await panel.getByRole("checkbox", { name: "Match case" }).check();
  await expect(panel.getByRole("status")).toHaveText("1 of 1 matches");
  await query.fill("[x]");
  await expect(panel.locator("mark")).toHaveText("[x]");
  await expect(panel.getByRole("status")).toHaveText("1 of 1 matches");
  await query.fill(".*");
  await expect(panel.getByRole("status")).toHaveText("No matches");
  await expect(
    panel.getByRole("button", { name: "Next match" }),
  ).toBeDisabled();
  await query.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(text);
  await expect.poll(() => db.editEvents.length).toBe(1);
});

test("peer edits update search results while search never steals the typing caret", async ({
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
    await createRoom(a);
    const [id, room] = [...db.rooms.entries()][0];
    await b.getByRole("button", { name: "Join a room", exact: true }).click();
    await b.getByLabel("Room code").fill(id);
    await b.getByLabel("Room password").fill(room.password);
    await b.getByRole("button", { name: "Join private room" }).click();
    await expect(b.getByLabel("Document content")).toBeEnabled();
    await a.getByLabel("Document content").fill("one shared word");
    await expect(b.getByLabel("Document content")).toHaveValue(
      "one shared word",
    );
    await a
      .getByRole("button", { name: "Find in document", exact: true })
      .click();
    const panel = a.getByRole("search", { name: "Find in document" });
    await panel.getByRole("searchbox", { name: "Find text" }).fill("shared");
    await expect(panel.getByRole("status")).toHaveText("1 of 1 matches");
    await b.getByLabel("Document content").fill("shared shared from peer");
    await expect(a.getByLabel("Document content")).toHaveValue(
      "shared shared from peer",
    );
    await expect(panel.getByRole("status")).toHaveText("1 of 2 matches");
    const editor = a.getByLabel("Document content");
    await editor.focus();
    await editor.press("Home");
    await editor.press("ArrowRight");
    await editor.press("z");
    await expect(editor).toHaveValue("szhared shared from peer");
    await expect(editor).toBeFocused();
    await expect
      .poll(() =>
        editor.evaluate(
          (element: HTMLTextAreaElement) => element.selectionStart,
        ),
      )
      .toBe(2);
    await expect(panel.getByRole("status")).toHaveText("1 of 1 matches");
  } finally {
    await left.close();
    await right.close();
  }
});

test("mobile find controls fit the viewport and leave shortcuts outside the editor untouched", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  const title = page.getByLabel("Project name");
  const prevented = await title.evaluate(
    (element) =>
      !element.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "f",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
  );
  expect(prevented).toBe(false);
  await expect(page.getByRole("search")).toHaveCount(0);
  await page.getByLabel("Document content").fill("mobile search content");
  await page
    .getByRole("button", { name: "Find in document", exact: true })
    .click();
  const panel = page.getByRole("search", { name: "Find in document" });
  await panel.getByRole("searchbox", { name: "Find text" }).fill("search");
  await expect(panel.getByRole("status")).toHaveText("1 of 1 matches");
  const bounds = await panel.boundingBox();
  expect(bounds).not.toBeNull();
  if (!bounds) throw new Error("Find panel has no rendered bounds");
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
});

test("off-screen matches scroll the editor while preserving query focus and mobile wrapping", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await createRoom(page);
  const editor = page.getByLabel("Document content");
  const text = "needle\n" + "line\n".repeat(100) + "W".repeat(100) + "needle";
  await editor.fill(text);
  await editor.evaluate((element: HTMLTextAreaElement) => {
    element.scrollTop = 0;
  });
  await page
    .getByRole("button", { name: "Find in document", exact: true })
    .click();
  const panel = page.getByRole("search", { name: "Find in document" });
  const query = panel.getByRole("searchbox", { name: "Find text" });
  await query.fill("needle");
  await query.press("Enter");
  await expect(panel.getByRole("status")).toHaveText("2 of 2 matches");
  await expect(query).toBeFocused();
  await expect
    .poll(() =>
      editor.evaluate((element: HTMLTextAreaElement) => element.scrollTop),
    )
    .toBeGreaterThan(0);
  // The last match follows 101 explicit lines, so its first pixel must be
  // inside the editor's scrolled viewport (not merely scrollTop > 0).
  const viewport = await editor.evaluate((element: HTMLTextAreaElement) => ({
    top: element.scrollTop,
    height: element.clientHeight,
    line: Number.parseFloat(getComputedStyle(element).lineHeight),
  }));
  expect(viewport.top).toBeLessThan(106 * viewport.line);
  expect(viewport.top + viewport.height).toBeGreaterThan(106 * viewport.line);
  const preview = panel.locator(".document-search-preview");
  await expect(preview.locator("mark")).toHaveText("needle");
  const bounds = await preview.locator("mark").boundingBox();
  expect(bounds).not.toBeNull();
  if (!bounds) throw new Error("Match preview is not rendered");
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
  await query.press("Enter");
  await expect
    .poll(() =>
      editor.evaluate((element: HTMLTextAreaElement) => element.scrollTop),
    )
    .toBe(0);
  await expect(query).toBeFocused();
  await expect(editor).toHaveValue(text);
});
