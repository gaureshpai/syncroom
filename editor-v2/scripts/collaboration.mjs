import assert from "node:assert/strict";

// Compare the content, ignoring the display names of other active editors.
function matches({ editor, values, italic }) {
  const body = document.querySelector(editor);
  if (!body) return false;
  const copy = body.cloneNode(true);
  for (const node of copy.querySelectorAll(".room-caret")) node.remove();
  if (
    italic &&
    !Array.from(copy.querySelectorAll("em")).some((mark) =>
      mark.textContent.includes(italic),
    )
  )
    return false;
  return values.includes(copy.textContent);
}

export async function collaboration({ a, b, c, editor }) {
  const pages = [a, b, c];
  const expectText = (page, values, italic) =>
    page.waitForFunction(matches, { editor, values, italic });
  const saved = (page) =>
    page.locator('[role="status"]').filter({ hasText: "Saved" }).waitFor();
  async function end(page) {
    // Let ProseMirror handle a real navigation key. A raw DOM selection can
    // be restored to the old model position when a remote caret refreshes.
    await page.locator(editor).focus();
    await page.keyboard.press("Control+End");
    await page.waitForFunction((selector) => {
      const body = document.querySelector(selector);
      const selection = window.getSelection();
      if (
        !body ||
        !selection?.isCollapsed ||
        !body.contains(selection.anchorNode)
      )
        return false;
      const tail = selection.getRangeAt(0).cloneRange();
      tail.setEnd(body, body.childNodes.length);
      const fragment = tail.cloneContents();
      for (const node of fragment.querySelectorAll(".room-caret"))
        node.remove();
      return !fragment.textContent;
    }, editor);
  }
  await Promise.all([saved(a), saved(b)]);
  let base = await c.locator(editor).evaluate((body) => {
    const copy = body.cloneNode(true);
    for (const node of copy.querySelectorAll(".room-caret")) node.remove();
    return copy.textContent;
  });
  await Promise.all(pages.map((page) => expectText(page, [base])));

  // Both writers remove the same suffix independently. A double delete would
  // eat the end of the existing draft. Concurrent insert order is CRDT-defined.
  for (const [round, first, second] of [
    [1, a, b],
    [2, b, a],
  ]) {
    const seed = "xyz";
    const owner = "Owner" + round;
    const guest = "Guest" + round;
    await end(a);
    await a.keyboard.insertText(seed);
    await Promise.all(pages.map((page) => expectText(page, [base + seed])));
    await saved(a);
    try {
      await Promise.all([a, b].map((page) => page.context().setOffline(true)));
      await Promise.all(
        [a, b].map(async (page) => {
          await end(page);
          for (const _ of seed) await page.keyboard.press("Backspace");
          await expectText(page, [base]);
          if (page === a && round === 1) await page.keyboard.press("Control+i");
          await page.keyboard.insertText(page === a ? owner : guest);
          await expectText(
            page,
            [base + (page === a ? owner : guest)],
            page === a && round === 1 ? owner : undefined,
          );
          await page
            .getByText(/Offline · changes/)
            .first()
            .waitFor();
        }),
      );
      assert.ok(await c.evaluate(matches, { editor, values: [base + seed] }));
      await first.context().setOffline(false);
      const interim = base + (first === a ? owner : guest);
      await expectText(c, [interim]);
      await saved(first);
      assert.ok(
        await second.evaluate(matches, {
          editor,
          values: [base + (second === a ? owner : guest)],
        }),
      );
      await second.context().setOffline(false);
      const orders = [base + owner + guest, base + guest + owner];
      await expectText(c, orders, "Owner1");
      base = (await c.evaluate(matches, { editor, values: [orders[0]] }))
        ? orders[0]
        : orders[1];
      await Promise.all(
        pages.map((page) => expectText(page, [base], "Owner1")),
      );
      await Promise.all([saved(a), saved(b)]);
    } finally {
      await Promise.all([a, b].map((page) => page.context().setOffline(false)));
    }
    await Promise.all(
      pages.map(async (page) => {
        await page.reload();
        await expectText(page, [base], "Owner1");
        assert.equal(
          await page.locator(editor).getAttribute("contenteditable"),
          page === c ? "false" : "true",
        );
      }),
    );
    console.log(
      "Concurrent offline delete, formatted merge and reload passed, round",
      round,
    );
  }
}
