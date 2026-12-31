"use client";

import { LoadingScreen } from "./LoadingScreen";
import { type Editor, Extension } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Download,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  type LucideIcon,
  MessageSquare,
  Printer,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo2,
  X,
} from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import "./editor.css";
import { FindBar, FindHighlight } from "./FindBar";
import { CompareDraft } from "./CompareDraft";
import { contentFor } from "../lib/editor-extensions";

type Peer = { clientId?: string; id: string; name: string; cursor?: unknown };
type Props = {
  doc: Y.Doc;
  roomId: string;
  user: { id: string; name: string; email: string };
  title: string;
  readOnly: boolean;
  owner?: boolean;
  peers: Peer[];
  onHistory?: () => void;
  onUpload: () => void;
  onCursor: (
    cursor: { anchor: Y.RelativePosition; head: Y.RelativePosition } | null,
  ) => void;
};

const presence = new PluginKey<Peer[]>("roomPresence");
const colors = ["#05735a", "#ad337a", "#bf5011", "#7243c4", "#1862cc"];

const Cursors = Extension.create({
  name: "roomCursors",
  addProseMirrorPlugins() {
    return [
      new Plugin<Peer[]>({
        key: presence,
        state: {
          init: () => [],
          apply: (tr, prev: Peer[]) => tr.getMeta(presence) ?? prev,
        },
        props: {
          decorations(state) {
            const sync = ySyncPluginKey.getState(state);
            if (!sync?.binding || sync.snapshot) return null;
            const decorations: Decoration[] = [];
            for (const peer of presence.getState(state) ?? []) {
              const cursor = peer.cursor as
                | { anchor?: unknown; head?: unknown }
                | undefined;
              if (!cursor?.anchor || !cursor.head) continue;
              try {
                const resolve = (position: unknown) =>
                  relativePositionToAbsolutePosition(
                    sync.doc,
                    sync.type,
                    Y.createRelativePositionFromJSON(position),
                    sync.binding.mapping,
                  );
                const head = resolve(cursor.head),
                  anchor = resolve(cursor.anchor);
                if (
                  head == null ||
                  anchor == null ||
                  Math.min(head, anchor) < 0 ||
                  Math.max(head, anchor) > state.doc.content.size
                )
                  continue;
                const color =
                  colors[
                    Array.from(peer.id).reduce(
                      (n, c) => n + c.charCodeAt(0),
                      0,
                    ) % colors.length
                  ];
                if (head !== anchor)
                  decorations.push(
                    Decoration.inline(
                      Math.min(head, anchor),
                      Math.max(head, anchor),
                      {
                        style: "--selection-color:" + color + "32",
                        class: "room-selection",
                      },
                    ),
                  );
                decorations.push(
                  Decoration.widget(
                    head,
                    () => {
                      const caret = document.createElement("span");
                      caret.className = "room-caret";
                      caret.style.color = color;
                      const label = document.createElement("span");
                      label.style.background = color;
                      label.textContent = peer.name;
                      caret.append(label);
                      return caret;
                    },
                    {
                      side: -1,
                      key: (peer.clientId ?? peer.id) + ":" + peer.name,
                    },
                  ),
                );
              } catch {
                // Ignore malformed or stale presence without interrupting typing.
              }
            }
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

/** Put pictures inside the page, since the file has no access to the room. */
async function embedPictures(body: HTMLElement) {
  let missing = 0;
  const images = body.querySelectorAll<HTMLImageElement>("img[data-file]");
  for (const image of images) {
    try {
      const response = await fetch(image.getAttribute("src") ?? "");
      if (!response.ok) throw Error();
      const data = await response.blob();
      image.src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(data);
      });
    } catch {
      missing++;
      image.removeAttribute("src");
    }
    image.removeAttribute("data-file");
    image.removeAttribute("data-room");
  }
  return missing;
}

async function exportDocument(editor: Editor, title: string, format: string) {
  let content = editor.getText({ blockSeparator: "\n" });
  if (format === "html") {
    const doc = document.implementation.createHTMLDocument(title);
    doc.body.innerHTML = editor.getHTML();
    const missing = await embedPictures(doc.body);
    if (
      missing &&
      !window.confirm(
        `${missing === 1 ? "One picture" : missing + " pictures"} could not be loaded. Download without ${missing === 1 ? "it" : "them"}?`,
      )
    )
      return;
    content =
      '<!doctype html><meta charset="utf-8"><style>body{font:11pt/1.5 Arial;max-width:660px;margin:5em auto;padding:0 1em;overflow-wrap:anywhere}p{margin:0;min-height:1.5em}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #b7bdc6;padding:4px 7px;vertical-align:top;text-align:left}img{max-width:100%;height:auto}</style>' +
      doc.head.innerHTML +
      doc.body.outerHTML;
  }
  const url = URL.createObjectURL(
    new Blob([content], {
      type: format === "html" ? "text/html" : "text/plain",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = (title || "Untitled document") + "." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const fonts = [
  "Arial",
  "Calibri",
  "Cambria",
  "Courier New",
  "Georgia",
  "Times New Roman",
  "Verdana",
];
const fontSizes = [
  8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 26, 28, 32, 36, 48, 60, 72,
];

type Command = [string, () => void];
function CommandList({
  label,
  commands,
}: {
  label: string;
  commands: Command[];
}) {
  const root = useRef<HTMLDetailsElement>(null);
  return (
    <details
      ref={root}
      name="document-commands"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget))
          e.currentTarget.open = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.currentTarget.open = false;
          e.currentTarget.querySelector("summary")?.focus();
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.currentTarget.open = true;
          const items = Array.from(e.currentTarget.querySelectorAll("button"));
          const i =
            e.target instanceof HTMLButtonElement
              ? items.indexOf(e.target)
              : -1;
          items[
            i < 0
              ? e.key === "ArrowDown"
                ? 0
                : items.length - 1
              : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length
          ]?.focus();
        }
      }}
    >
      <summary>{label}</summary>
      <div>
        {commands.map(([name, run]) => (
          <button
            type="button"
            key={name}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (root.current) {
                root.current.open = false;
                root.current.querySelector("summary")?.focus();
              }
              run();
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </details>
  );
}
function Action({
  icon: Icon,
  label,
  run,
  active,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  run: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      <Icon size={17} strokeWidth={2} />
    </button>
  );
}

/** Counting reads the whole document, so wait for a pause in a long one. */
function Counts({ editor }: { editor: Editor }) {
  const body = editor.state.doc;
  const count = () => {
    const text = editor.getText();
    return { words: text.match(/\S+/g)?.length ?? 0, characters: text.length };
  };
  const [{ words, characters }, set] = useState(count);
  const latest = useRef(count);
  latest.current = count;
  const counted = useRef(body);
  useEffect(() => {
    if (counted.current === body) return;
    const timer = setTimeout(
      () => {
        counted.current = body;
        if (!editor.isDestroyed) set(latest.current());
      },
      body.content.size > 100_000 ? 1000 : 0,
    );
    return () => clearTimeout(timer);
  }, [editor, body]);
  return (
    <div className="room-stats">
      {words} {words === 1 ? "word" : "words"} · {characters}{" "}
      {characters === 1 ? "character" : "characters"}
    </div>
  );
}

type Note = {
  name: string;
  quote: string;
  body: string;
  time: number;
  userId?: string;
};
function Comments({
  editor,
  doc,
  user,
  readOnly,
  owner,
  close,
}: Pick<Props, "doc" | "user" | "readOnly" | "owner"> & {
  editor: Editor;
  close: () => void;
}) {
  const notes = doc.getMap<Note>("comments");
  const [items, setItems] = useState(() => Array.from(notes.entries()));
  const [message, setMessage] = useState("");
  useEffect(() => {
    function update() {
      setItems(
        Array.from(notes.entries())
          .filter(([, note]) => note && typeof note.time === "number")
          .sort((a, b) => b[1].time - a[1].time),
      );
    }
    update();
    notes.observe(update);
    return () => notes.unobserve(update);
  }, [notes]);
  const { from, to } = editor.state.selection;
  const quote = editor.state.doc.textBetween(from, to, " ").slice(0, 250);
  return (
    <aside className="room-comments">
      <header>
        <strong>Comments ({items.length})</strong>
        <button type="button" aria-label="Close comments" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {!readOnly && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!message.trim()) return;
            notes.set(crypto.getRandomValues(new Uint32Array(4)).join("-"), {
              name: user.name,
              quote,
              body: message.trim(),
              time: Date.now(),
              // The server corrects this and the name if they are not ours.
              userId: user.id,
            });
            setMessage("");
          }}
        >
          {quote && <blockquote>{quote}</blockquote>}
          <textarea
            aria-label="Add a comment"
            placeholder="Add a comment…"
            rows={3}
            maxLength={3000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <button type="submit" disabled={!message.trim()}>
            Comment
          </button>
        </form>
      )}
      {!items.length && <p>No comments yet.</p>}
      {items.map(([id, note]) => {
        if (
          typeof note?.name !== "string" ||
          typeof note.body !== "string" ||
          typeof note.quote !== "string"
        )
          return null;
        return (
          <article key={id}>
            <strong>{note.name}</strong>
            {note.quote && <blockquote>{note.quote}</blockquote>}
            <p>{note.body}</p>
            {!readOnly &&
              (owner || !note.userId || note.userId === user.id) && (
                <button type="button" onClick={() => notes.delete(id)}>
                  Resolve
                </button>
              )}
          </article>
        );
      })}
    </aside>
  );
}
export default function RoomEditor({
  doc,
  roomId,
  user,
  title,
  readOnly,
  owner,
  peers,
  onHistory,
  onUpload,
  onCursor,
}: Props) {
  const [comments, setComments] = useState(false);
  const [zoom, setZoom] = useState(100);
  const send = useRef(onCursor);
  useEffect(() => {
    send.current = onCursor;
  }, [onCursor]);
  const editor = useEditor(
    {
      immediatelyRender: false,
      shouldRerenderOnTransaction: true,
      editable: !readOnly,
      editorProps: {
        attributes: {
          "aria-label": "Document body",
          role: "textbox",
          "aria-multiline": "true",
          spellcheck: "true",
        },
      },
      extensions: [
        ...contentFor(roomId),
        Collaboration.configure({ document: doc, field: "content" }),
        Cursors,
        FindHighlight,
      ],
    },
    [doc, roomId],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!readOnly, false);
    function publish() {
      if (!editor?.isFocused || readOnly) return;
      const sync = ySyncPluginKey.getState(editor.state);
      if (!sync?.binding) return;
      const relative = (pos: number) =>
        absolutePositionToRelativePosition(
          pos,
          sync.type,
          sync.binding.mapping,
        );
      const { head, anchor } = editor.state.selection;
      send.current({ anchor: relative(anchor), head: relative(head) });
    }
    const clear = () => send.current(null);
    editor
      .on("selectionUpdate", publish)
      .on("focus", publish)
      .on("blur", clear);
    return () => {
      editor
        .off("selectionUpdate", publish)
        .off("focus", publish)
        .off("blur", clear);
      clear();
    };
  }, [editor, readOnly]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(presence, peers).setMeta("addToHistory", false),
    );
  }, [editor, peers]);

  const [finding, setFinding] = useState(false);
  function find() {
    setFinding(true);
    document.querySelector<HTMLInputElement>(".room-find input")?.select();
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "f" &&
        !document.querySelector("dialog[open]") &&
        (editor?.isFocused ||
          (e.target instanceof Element && e.target.closest(".room-editor")))
      ) {
        e.preventDefault();
        setFinding(true);
        document.querySelector<HTMLInputElement>(".room-find input")?.select();
      }
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [editor]);
  if (!editor || editor.isDestroyed)
    return <LoadingScreen size="panel" label="Preparing editor…" />;
  const chain = () => editor.chain().focus();
  const style = editor.getAttributes("textStyle");
  const level = editor.getAttributes("heading").level || 0;
  const font = (style.fontFamily || "Arial").split(",")[0].replace(/"/g, "");
  const fontSize =
    style.fontSize || ["11", "24", "18", "15", "13", "12", "11"][level] + "pt";
  const long = editor.state.doc.childCount > 400;
  function editLink() {
    if (!editor) return;
    const href = window.prompt(
      "Link URL (leave blank to remove)",
      editor.getAttributes("link").href || "",
    );
    if (href === null) return;
    if (!href.trim()) {
      chain().extendMarkRange("link").unsetLink().run();
      return;
    }
    const url = /^(https?:\/\/|mailto:)/i.test(href.trim())
      ? href.trim()
      : "https://" + href.trim();
    if (!URL.canParse(url)) {
      window.alert("Enter a valid URL.");
      return;
    }
    if (editor.state.selection.empty && !editor.isActive("link")) {
      chain()
        .insertContent({
          type: "text",
          text: url,
          marks: [{ type: "link", attrs: { href: url } }],
        })
        .run();
    } else chain().extendMarkRange("link").setLink({ href: url }).run();
  }
  return (
    <div className="room-editor">
      <nav className="room-menus" aria-label="Document commands">
        <CommandList
          label="File"
          commands={[
            ["Upload Word document (.docx)…", onUpload],
            ["Download as HTML", () => exportDocument(editor, title, "html")],
            [
              "Download as plain text",
              () => exportDocument(editor, title, "txt"),
            ],
            ["Print…", () => window.print()],
            ...(onHistory ? [["Version history", onHistory] as Command] : []),
          ]}
        />
        <CommandList
          label="Edit"
          commands={[
            [readOnly ? "Find…" : "Find and replace…", find],
            ...(!readOnly
              ? ([
                  ["Undo", () => chain().undo().run()],
                  ["Redo", () => chain().redo().run()],
                ] as Command[])
              : []),
          ]}
        />
        <CommandList
          label="View"
          commands={[
            ["Toggle comments", () => setComments(!comments)],
            ["Reset zoom", () => setZoom(100)],
            [
              "Zoom in",
              () =>
                setZoom(
                  zoom === 75
                    ? 90
                    : zoom === 90
                      ? 100
                      : Math.min(200, zoom + 25),
                ),
            ],
            [
              "Zoom out",
              () =>
                setZoom(
                  zoom === 100
                    ? 90
                    : zoom === 90
                      ? 75
                      : Math.max(50, zoom - 25),
                ),
            ],
          ]}
        />
        {!readOnly && (
          <CommandList
            label="Format"
            commands={[
              ["Bold", () => chain().toggleBold().run()],
              ["Italic", () => chain().toggleItalic().run()],
              ["Underline", () => chain().toggleUnderline().run()],
              [
                "Clear formatting",
                () => chain().unsetAllMarks().clearNodes().run(),
              ],
            ]}
          />
        )}
        {!readOnly && editor.isActive("table") && (
          <CommandList
            label="Table"
            commands={[
              ["Insert row above", () => chain().addRowBefore().run()],
              ["Insert row below", () => chain().addRowAfter().run()],
              ["Insert column left", () => chain().addColumnBefore().run()],
              ["Insert column right", () => chain().addColumnAfter().run()],
              ["Delete row", () => chain().deleteRow().run()],
              ["Delete column", () => chain().deleteColumn().run()],
              ["Delete table", () => chain().deleteTable().run()],
            ]}
          />
        )}
      </nav>
      <fieldset className="room-tools" aria-label="Document tools">
        {!readOnly && (
          <>
            <Action
              label="Undo (Ctrl+Z)"
              icon={Undo2}
              disabled={!editor.can().undo()}
              run={() => chain().undo().run()}
            />
            <Action
              label="Redo (Ctrl+Y)"
              icon={Redo2}
              disabled={!editor.can().redo()}
              run={() => chain().redo().run()}
            />
          </>
        )}
        <Action
          label="Comments"
          icon={MessageSquare}
          run={() => setComments(!comments)}
          active={comments}
        />
        <Action label="Print" icon={Printer} run={() => window.print()} />
        <CompareDraft read={() => editor.getText({ blockSeparator: "\n" })} />
        <label className="room-download" title="Download">
          <Download size={17} />
          <select
            aria-label="Download"
            value=""
            onChange={(e) => exportDocument(editor, title, e.target.value)}
          >
            <option disabled value="">
              Download
            </option>
            <option value="html">Web page (.html)</option>
            <option value="txt">Plain text (.txt)</option>
          </select>
        </label>
        <select
          aria-label="Zoom"
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
        >
          {[50, 75, 90, 100, 125, 150, 175, 200].map((z) => (
            <option key={z} value={z}>
              {z}%
            </option>
          ))}
        </select>
        {!readOnly && (
          <>
            <span />
            <select
              aria-label="Paragraph style"
              value={level}
              onChange={(e) => {
                const n = Number(e.target.value) as 1 | 2 | 3 | 4 | 5 | 6;
                if (n) chain().setHeading({ level: n }).run();
                else chain().setParagraph().run();
              }}
            >
              <option value={0}>Normal text</option>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option value={n} key={n}>
                  Heading {n}
                </option>
              ))}
            </select>
            <select
              aria-label="Font"
              value={font}
              onChange={(e) => chain().setFontFamily(e.target.value).run()}
            >
              {!fonts.includes(font) && <option>{font}</option>}
              {fonts.map((font) => (
                <option key={font}>{font}</option>
              ))}
            </select>
            <select
              aria-label="Font size"
              value={fontSize}
              onChange={(e) => chain().setFontSize(e.target.value).run()}
            >
              {!fontSizes.some((n) => n + "pt" === fontSize) && (
                <option value={fontSize}>{fontSize.replace("pt", "")}</option>
              )}
              {fontSizes.map((n) => (
                <option key={n} value={n + "pt"}>
                  {n}
                </option>
              ))}
            </select>
            <span />
            <Action
              icon={Bold}
              label="Bold (Ctrl+B)"
              active={editor.isActive("bold")}
              run={() => chain().toggleBold().run()}
            />
            <Action
              icon={Italic}
              label="Italic (Ctrl+I)"
              active={editor.isActive("italic")}
              run={() => chain().toggleItalic().run()}
            />
            <Action
              icon={Underline}
              label="Underline (Ctrl+U)"
              active={editor.isActive("underline")}
              run={() => chain().toggleUnderline().run()}
            />
            <Action
              icon={Strikethrough}
              label="Strikethrough"
              active={editor.isActive("strike")}
              run={() => chain().toggleStrike().run()}
            />
            <label className="room-color" title="Text color">
              <b style={{ borderColor: style.color || "#202124" }}>A</b>
              <input
                aria-label="Text color"
                type="color"
                value={
                  /^#[\da-f]{6}$/i.test(style.color) ? style.color : "#202124"
                }
                onChange={(e) => chain().setColor(e.target.value).run()}
              />
            </label>
            <Action
              icon={Highlighter}
              label="Highlight"
              active={editor.isActive("highlight")}
              run={() => chain().toggleHighlight().run()}
            />
            <Action
              icon={Link2}
              label="Insert or edit link"
              active={editor.isActive("link")}
              run={editLink}
            />
            <span />
            {(
              [
                ["left", AlignLeft],
                ["center", AlignCenter],
                ["right", AlignRight],
                ["justify", AlignJustify],
              ] as const
            ).map(([align, icon]) => (
              <Action
                key={align}
                icon={icon}
                label={"Align " + align}
                active={editor.isActive({ textAlign: align })}
                run={() => chain().setTextAlign(align).run()}
              />
            ))}
            <span />
            <Action
              icon={List}
              label="Bulleted list"
              active={editor.isActive("bulletList")}
              run={() => chain().toggleBulletList().run()}
            />
            <Action
              icon={ListOrdered}
              label="Numbered list"
              active={editor.isActive("orderedList")}
              run={() => chain().toggleOrderedList().run()}
            />
            <Action
              icon={Quote}
              label="Block quote"
              active={editor.isActive("blockquote")}
              run={() => chain().toggleBlockquote().run()}
            />
            <Action
              icon={RemoveFormatting}
              label="Clear formatting"
              run={() => chain().unsetAllMarks().clearNodes().run()}
            />
          </>
        )}
      </fieldset>
      {finding && (
        <FindBar
          editor={editor}
          readOnly={readOnly}
          close={() => {
            setFinding(false);
            editor.commands.focus();
          }}
        />
      )}{" "}
      <div className="room-body">
        <div className="room-scroll">
          <EditorContent
            editor={editor}
            className={long ? "room-page room-long" : "room-page"}
            style={{ "--page-zoom": zoom / 100 } as CSSProperties}
          />
        </div>
        {comments && (
          <Comments
            key={doc.clientID}
            doc={doc}
            editor={editor}
            user={user}
            readOnly={readOnly}
            owner={owner}
            close={() => setComments(false)}
          />
        )}
      </div>
      <Counts editor={editor} />
    </div>
  );
}
