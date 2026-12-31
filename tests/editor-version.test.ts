import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { contentExtensions } from "../lib/editor-extensions";
import { editorVersion, outdatedTab } from "../lib/editor-version";

test("changing what a document can contain requires a new editor version", () => {
  const { nodes, marks } = getSchema(contentExtensions);
  const describe = (types: object) =>
    Object.entries(types)
      .map(([name, type]) => [name, ...Object.keys(type.attrs ?? {})].join(" "))
      .sort();
  // If this fails, raise editorVersion and record the new format under it.
  const formats: Record<number, object> = {
    1: {
      nodes: [
        "blockquote",
        "bulletList",
        "codeBlock language",
        "doc",
        "hardBreak",
        "heading textAlign level",
        "horizontalRule",
        "listItem",
        "orderedList type start",
        "paragraph textAlign",
        "text",
      ],
      marks: [
        "bold",
        "code",
        "highlight",
        "italic",
        "link href target rel class title",
        "strike",
        "textStyle fontFamily fontSize color",
        "underline",
      ],
    },
    2: {
      nodes: [
        "blockquote",
        "bulletList",
        "codeBlock language",
        "doc",
        "hardBreak",
        "heading textAlign level",
        "horizontalRule",
        "image file alt width height",
        "listItem",
        "orderedList type start",
        "paragraph textAlign space indent",
        "table",
        "tableCell background colspan rowspan colwidth align",
        "tableHeader background colspan rowspan colwidth align",
        "tableRow",
        "text",
      ],
      marks: [
        "bold",
        "code",
        "highlight",
        "italic",
        "link href target rel class title",
        "strike",
        "textStyle fontFamily fontSize color",
        "underline",
      ],
    },
  };
  assert.deepEqual(
    { nodes: describe(nodes), marks: describe(marks) },
    formats[editorVersion],
  );
});

test("only tabs with this build's format may sync", () => {
  assert.equal(outdatedTab(undefined, 1), false);
  assert.equal(outdatedTab(1, 1), false);
  // After the next format change, every older tab is refused.
  for (const sent of [undefined, null, 1, "2", 3])
    assert.equal(outdatedTab(sent, 2), true);
  assert.equal(outdatedTab(2, 2), false);
});
