import { type Editor, Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { useEffect, useMemo, useRef, useState } from "react";

type Hit = { from: number; to: number };
const active = new PluginKey<Hit | null>("findMatch");

export const FindHighlight = Extension.create({
  name: "findHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin<Hit | null>({
        key: active,
        state: {
          init: () => null,
          apply(tr, prev) {
            return tr.docChanged
              ? null
              : tr.getMeta(active) === undefined
                ? prev
                : tr.getMeta(active);
          },
        },
        props: {
          decorations(state) {
            const hit = active.getState(state);
            return hit
              ? DecorationSet.create(state.doc, [
                  Decoration.inline(hit.from, hit.to, { class: "room-match" }),
                ])
              : null;
          },
        },
      }),
    ];
  },
});

// Mark changes split text nodes. Match across those boundaries, but never across blocks or inline atoms.
function matches(doc: Node, query: string, exact: boolean) {
  const hits: Hit[] = [];
  if (!query) return hits;
  const pattern = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    exact ? "gu" : "giu",
  );
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    const text = block.textBetween(0, block.content.size, "", "\n");
    for (const match of text.matchAll(pattern)) {
      const from = pos + 1 + match.index;
      hits.push({ from, to: from + match[0].length });
    }
    return false;
  });
  return hits;
}

export function FindBar({
  editor,
  readOnly,
  close,
}: {
  editor: Editor;
  readOnly: boolean;
  close: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [exact, setExact] = useState(false);
  const [index, setIndex] = useState(0);
  const doc = editor.state.doc;
  const hits = useMemo(() => matches(doc, query, exact), [doc, query, exact]);
  const current = index < hits.length ? index : 0;
  const hit = hits[current];
  useEffect(() => {
    input.current?.focus();
    return () => {
      if (!editor.isDestroyed)
        editor.view.dispatch(editor.state.tr.setMeta(active, null));
    };
  }, [editor]);
  useEffect(() => {
    if (editor.isDestroyed || doc !== editor.state.doc) return;
    editor.view.dispatch(editor.state.tr.setMeta(active, hit ?? null));
    editor.view.dom
      .querySelector(".room-match")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [editor, hit, doc]);
  function move(by: number) {
    if (hits.length) setIndex((current + by + hits.length) % hits.length);
  }
  function replace(all: boolean) {
    if (!hit || readOnly || !editor.isEditable || editor.state.doc !== doc)
      return;
    const tr = editor.state.tr;
    for (const { from, to } of all ? [...hits].reverse() : [hit]) {
      tr.insertText(replacement, from, to);
    }
    editor.view.dispatch(tr);
    setIndex(all ? 0 : current);
  }
  return (
    <form
      className="room-find"
      aria-label="Find in document"
      onSubmit={(e) => {
        e.preventDefault();
        move(1);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
        if (e.key === "Enter" && e.shiftKey) {
          e.preventDefault();
          move(-1);
        }
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label="Find"
        maxLength={2048}
        placeholder="Find"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
      />
      <label>
        <input
          type="checkbox"
          checked={exact}
          onChange={(e) => {
            setExact(e.target.checked);
            setIndex(0);
          }}
        />{" "}
        Match case
      </label>
      <output>
        {hit ? current + 1 : 0} of {hits.length}
      </output>
      <button type="button" disabled={!hit} onClick={() => move(-1)}>
        Previous
      </button>
      <button type="submit" disabled={!hit}>
        Next
      </button>
      {!readOnly && (
        <>
          <input
            type="text"
            aria-label="Replace with"
            placeholder="Replace with"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <button type="button" disabled={!hit} onClick={() => replace(false)}>
            Replace
          </button>
          <button
            type="button"
            disabled={
              !hit ||
              hits.length > 1000 ||
              hits.length * replacement.length > 100000
            }
            onClick={() => replace(true)}
          >
            Replace all
          </button>
          {(hits.length > 1000 ||
            hits.length * replacement.length > 100000) && (
            <span>
              Narrow your search or shorten the replacement to replace all.
            </span>
          )}
        </>
      )}
      <button type="button" onClick={close}>
        Close find
      </button>
    </form>
  );
}
