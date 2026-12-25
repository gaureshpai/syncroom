import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { editor, owner, start, until } from "../../scripts/live-fixture.mjs";

let app;
before(async () => {
  app = await start();
});
after(() => app.stop());

for (const [age, version] of [
  ["older", 0],
  ["newer", 2],
])
  test(`a tab from ${age} code can neither read nor write`, async () => {
    const roomId = await app.share();
    const a = app.tab(owner, roomId);
    const b = app.tab(editor, roomId);
    await Promise.all([a.saved(), b.saved()]);
    // The site is updated while this tab stays open with an unsent edit.
    b.offline = true;
    b.type("unsent words");
    await until(() => /Offline/.test(b.view.status), "offline");
    b.rewrite = (body) => ({ ...body, editorVersion: version });
    b.online();
    await until(() => b.view.status === "Disconnected", "refusal");
    assert.match(b.view.error, /out of date. Reload/);
    const sent = b.requests;
    a.type("new content");
    await a.saved();
    assert.equal(b.requests, sent, "The old tab stops asking");
    assert.ok(!a.text().includes("unsent words"));
    // Reloading keeps the edit and rejoins on the current build.
    b.close();
    const reloaded = app.tab(editor, roomId, b.storage);
    await a.shows("unsent words");
    await reloaded.shows("new content");
    await reloaded.saved();
    assert.equal(a.text(), reloaded.text());
    a.close();
    reloaded.close();
  });

test("a tab opened before versions existed keeps working for now", async () => {
  const roomId = await app.share();
  const a = app.tab(owner, roomId);
  const b = app.tab(editor, roomId);
  b.rewrite = ({ editorVersion: _, known: __, topic: ___, ...body }) => body;
  await Promise.all([a.saved(), b.saved()]);
  b.type("from the previous build");
  await a.shows("from the previous build");
  a.close();
  b.close();
});
