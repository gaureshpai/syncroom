"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "../lib/supabase";
import {
  connectToRoom,
  replaceRoomText,
  type RoomConnection,
} from "../lib/yjs-room";

const starter = `A quiet room for better thinking\n\nWe are using this document to learn how collaborative editing works. Once Supabase Realtime connects, open a second browser or device and watch both clients converge on the same room.\n\nThe useful idea is simple: each person makes changes to a local Yjs document. The CRDT merges those updates without asking one central server to choose a winner.\n\nSupabase Realtime carries the WebSocket updates and Supabase Postgres persists the Yjs state.`;
const collaborators = [
  { initials: "AM", name: "Asha Menon", color: "coral" },
  { initials: "RK", name: "Rohan Kapoor", color: "mint" },
  { initials: "You", name: "You", color: "blue" },
];
const roomName = "quiet-room";
const starterComments = [
  {
    initials: "AM",
    name: "Asha Menon",
    color: "coral",
    text: "Should we use this paragraph to explain why a CRDT is useful?",
  },
  {
    initials: "RK",
    name: "Rohan Kapoor",
    color: "mint",
    text: "Yes. Keep it concrete and show the merge in two tabs.",
  },
];

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <span className="icon" aria-hidden="true">
      {children}
    </span>
  );
}

export default function Home() {
  const [content, setContent] = useState(starter);
  const [saved, setSaved] = useState(true);
  const [activeTab, setActiveTab] = useState<"comments" | "activity">(
    "comments",
  );
  const [showLearn, setShowLearn] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [email, setEmail] = useState("");
  const [inviteCopied, setInviteCopied] = useState(false);
  const [loginStatus, setLoginStatus] = useState("");
  const [activeNav, setActiveNav] = useState("Documents");
  const [comments, setComments] = useState(starterComments);
  const [commentDraft, setCommentDraft] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [backendStatus, setBackendStatus] = useState(
    "Checking Supabase Realtime",
  );
  const [roomStatus, setRoomStatus] = useState<
    "connecting" | "connected" | "synced" | "disconnected" | "error"
  >(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
      ? "connecting"
      : "error",
  );
  const roomRef = useRef<RoomConnection | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    try {
      roomRef.current = connectToRoom(
        roomName,
        starter,
        setContent,
        (status) => {
          setRoomStatus(status);
          setSaved(status === "synced");
        },
      );
    } catch {
      setRoomStatus("error");
      setSaved(false);
    }
    fetch("/api/health")
      .then((response) => response.json())
      .then((data: { transport?: string }) =>
        setBackendStatus(
          data.transport === "supabase-realtime"
            ? "Supabase Realtime WebSocket configured"
            : "Supabase Realtime is not configured",
        ),
      )
      .catch(() => setBackendStatus("Realtime status unavailable"));
    return () => roomRef.current?.disconnect();
  }, []);

  const wordCount = useMemo(
    () => (content.trim() ? content.trim().split(/\s+/).length : 0),
    [content],
  );

  async function copyInvite() {
    await navigator.clipboard?.writeText(
      window.location.href + "?room=quiet-room",
    );
    setInviteCopied(true);
    window.setTimeout(() => setInviteCopied(false), 1800);
  }

  async function signIn() {
    const client = getSupabaseBrowserClient();
    if (!client) {
      setShowLogin(false);
      return;
    }
    setLoginStatus("Sending a sign in link");
    const { error } = await client.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin },
    });
    setLoginStatus(
      error
        ? "Could not send the link. Check your Supabase settings."
        : "Check your inbox for the sign in link.",
    );
  }

  function formatSelection(prefix: string, suffix = prefix) {
    const textarea = textareaRef.current;
    if (!textarea || !roomRef.current) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = content.slice(start, end) || "text";
    replaceRoomText(
      roomRef.current,
      `${content.slice(0, start)}${prefix}${selected}${suffix}${content.slice(end)}`,
    );
    window.requestAnimationFrame(() =>
      textarea.setSelectionRange(
        start + prefix.length,
        start + prefix.length + selected.length,
      ),
    );
  }

  function applyTextStyle(style: string) {
    const markers: Record<string, [string, string]> = {
      Normal: ["", ""],
      "Heading 1": ["# ", ""],
      "Heading 2": ["## ", ""],
    };
    const [prefix, suffix] = markers[style] ?? markers.Normal;
    formatSelection(prefix, suffix);
  }

  function addComment() {
    if (!commentDraft.trim()) return;
    setComments((current) => [
      ...current,
      {
        initials: "You",
        name: "You",
        color: "blue",
        text: commentDraft.trim(),
      },
    ]);
    setCommentDraft("");
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#editor" aria-label="Syncroom home">
          <span className="brand-mark">◒</span>
          <span>syncroom</span>
        </a>
        <div className="room-label">
          <span className="live-dot" /> Quiet room{" "}
          <span className="room-id">SR 042</span>
        </div>
        <div className="top-actions">
          <button
            className="ghost-button"
            onClick={() => setShowLearn(!showLearn)}
            aria-expanded={showLearn}
          >
            <Icon>◈</Icon> Learn the stack
          </button>
          <button className="primary-button" onClick={copyInvite}>
            <Icon>↗</Icon> {inviteCopied ? "Invite copied" : "Invite people"}
          </button>
          <button
            className="avatar avatar-you"
            onClick={() => setShowLogin(true)}
            aria-label="Open account"
          >
            AM
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar" aria-label="Workspace navigation">
          <div className="workspace-switcher">
            <span className="workspace-icon">Q</span>
            <span>
              <b>Quiet room</b>
              <small>Personal workspace</small>
            </span>
            <span className="chevron">⌄</span>
          </div>
          <div className="sidebar-label">Workspace</div>
          <nav>
            <button
              className={`nav-item ${activeNav === "Documents" ? "active" : ""}`}
              onClick={() => setActiveNav("Documents")}
            >
              <Icon>▤</Icon> Documents <span className="count">3</span>
            </button>
            <button
              className={`nav-item ${activeNav === "Shared with me" ? "active" : ""}`}
              onClick={() => setActiveNav("Shared with me")}
            >
              <Icon>⌁</Icon> Shared with me
            </button>
            <button
              className={`nav-item ${activeNav === "Starred" ? "active" : ""}`}
              onClick={() => setActiveNav("Starred")}
            >
              <Icon>☆</Icon> Starred
            </button>
          </nav>
          <div className="sidebar-label learn-label">Room transport</div>
          <div className="concept-note">
            <span className="concept-icon">⟁</span>
            <div>
              <b>Yjs CRDT room</b>
              <p>Realtime updates persist in Supabase Postgres.</p>
            </div>
          </div>
          <div className="sidebar-bottom">
            <button className="nav-item" onClick={() => setShowLearn(true)}>
              <Icon>?</Icon> Help center
            </button>
            <button className="nav-item" onClick={() => setShowSettings(true)}>
              <Icon>⚙</Icon> Settings
            </button>
          </div>
        </aside>

        <section className="content-area" id="editor">
          <div className="breadcrumbs">
            <span>Documents</span>
            <span>/</span>
            <b>Quiet room notes</b>
            <span className="save-state">
              <span className={saved ? "save-dot" : "save-dot saving"} />{" "}
              {roomStatus === "synced"
                ? "Synced to Supabase Realtime"
                : roomStatus === "error"
                  ? "Supabase persistence unavailable"
                  : "Connecting"}
            </span>
          </div>
          <div className="document-layout">
            <article className="document-card">
              <div
                className="document-toolbar"
                role="toolbar"
                aria-label="Document formatting"
              >
                <select
                  aria-label="Text style"
                  defaultValue="Normal"
                  onChange={(event) => applyTextStyle(event.target.value)}
                >
                  <option>Normal</option>
                  <option>Heading 1</option>
                  <option>Heading 2</option>
                </select>
                <span className="toolbar-divider" />
                <button title="Bold" onClick={() => formatSelection("**")}>
                  <b>B</b>
                </button>
                <button title="Italic" onClick={() => formatSelection("*")}>
                  <i>I</i>
                </button>
                <button title="Underline" onClick={() => formatSelection("__")}>
                  <u>U</u>
                </button>
                <span className="toolbar-divider" />
                <button
                  title="Add bullet marker"
                  onClick={() => formatSelection("• ", "")}
                >
                  ☷
                </button>
                <button
                  title="Add link marker"
                  onClick={() => formatSelection("[", "](url)")}
                >
                  ↗
                </button>
                <span className="toolbar-spacer" />
                <span className="zoom">100%</span>
                <button
                  title="Show room settings"
                  onClick={() => setShowSettings(true)}
                >
                  •••
                </button>
              </div>
              <div className="paper-wrap">
                <div className="paper-meta">
                  PRIVATE NOTE <span>•</span> YJS CRDT ROOM
                </div>
                <h1>Quiet room notes</h1>
                <p className="editor-hint">Click here and start typing</p>
                <textarea
                  aria-label="Document content"
                  ref={textareaRef}
                  value={content}
                  disabled={roomStatus !== "synced"}
                  onChange={(event) => {
                    setSaved(false);
                    if (roomRef.current)
                      replaceRoomText(roomRef.current, event.target.value);
                  }}
                  spellCheck={true}
                />
              </div>
              <div className="document-footer">
                <span>{wordCount} words</span>
                <span>English (US)</span>
                <span className="footer-spacer" />
                <span>
                  <span className="green-check">✓</span>{" "}
                  {roomStatus === "synced"
                    ? "Yjs update persisted in Postgres"
                    : "Waiting for Supabase Realtime"}
                </span>
              </div>
            </article>
            <aside className="right-rail">
              <div className="rail-header">
                <div>
                  <b>Room activity</b>
                  <small>3 people can edit</small>
                </div>
                <button
                  className="close-rail"
                  aria-label="Show activity"
                  onClick={() => setActiveTab("activity")}
                >
                  •••
                </button>
              </div>
              <div className="presence-list">
                {collaborators.map((person) => (
                  <div className="presence" key={person.name}>
                    <span className={`avatar avatar-${person.color}`}>
                      {person.initials}
                    </span>
                    <span>{person.name}</span>
                    <span className="presence-status" />
                  </div>
                ))}
              </div>
              <div className="tabs">
                <button
                  className={activeTab === "comments" ? "tab active" : "tab"}
                  onClick={() => setActiveTab("comments")}
                >
                  Comments <span>{comments.length}</span>
                </button>
                <button
                  className={activeTab === "activity" ? "tab active" : "tab"}
                  onClick={() => setActiveTab("activity")}
                >
                  Activity
                </button>
              </div>
              {activeTab === "comments" ? (
                <div className="comments">
                  {comments.map((comment) => (
                    <div
                      className="comment"
                      key={`${comment.name}-${comment.text}`}
                    >
                      <span className={`avatar avatar-${comment.color} small`}>
                        {comment.initials}
                      </span>
                      <div>
                        <b>{comment.name}</b>
                        <time>just now</time>
                        <p>{comment.text}</p>
                        <button
                          className="reply"
                          onClick={() => setCommentDraft(`@${comment.name} `)}
                        >
                          Reply
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="comment-composer">
                    <input
                      aria-label="Comment"
                      value={commentDraft}
                      onChange={(event) => setCommentDraft(event.target.value)}
                      placeholder="Write a comment"
                    />
                    <button
                      className="comment-button"
                      onClick={addComment}
                      disabled={!commentDraft.trim()}
                    >
                      Post comment
                    </button>
                  </div>
                </div>
              ) : (
                <div className="activity-list">
                  <p>
                    <b>You</b> edited the document <time>just now</time>
                  </p>
                  <p>
                    <b>Rohan Kapoor</b> joined the room <time>4 min ago</time>
                  </p>
                  <p>
                    <b>Asha Menon</b> added a comment <time>6 min ago</time>
                  </p>
                </div>
              )}
            </aside>
          </div>
        </section>
      </div>

      {showLearn && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="learn-title"
        >
          <div className="learn-modal">
            <button
              className="modal-close"
              onClick={() => setShowLearn(false)}
              aria-label="Close learning map"
            >
              ×
            </button>
            <span className="eyebrow">The learning map</span>
            <h2 id="learn-title">How this document actually syncs</h2>
            <p className="learn-intro">
              This app has a real editable textarea backed by Yjs. Every edit
              must reach Supabase Realtime and load persisted state before the
              editor becomes editable.
            </p>
            <div className="map-grid">
              <div className="map-card">
                <span className="map-number">01</span>
                <b>Editor surface</b>
                <p>
                  Typing fires an input event. The change is applied to a shared
                  Y.Text, then React renders the new value.
                </p>
              </div>
              <div className="map-card">
                <span className="map-number">02</span>
                <b>Yjs document</b>
                <p>
                  Y.Doc stores a shared Y.Text and emits binary updates with a
                  client identity for each local transaction.
                </p>
              </div>
              <div className="map-card">
                <span className="map-number">03</span>
                <b>CRDT transport</b>
                <p>
                  SupabaseProvider sends Yjs updates over a Realtime WebSocket.
                  Browser storage is not the source of truth.
                </p>
              </div>
              <div className="map-card">
                <span className="map-number">04</span>
                <b>Persistence and identity</b>
                <p>
                  SupabasePersistence stores Yjs state in Postgres. Vercel
                  serves the UI and health API; it does not store keystrokes.
                </p>
              </div>
            </div>
            <button
              className="primary-button full"
              onClick={() => setShowLearn(false)}
            >
              Back to document
            </button>
          </div>
        </div>
      )}

      <footer className="footer">
        <span>Syncroom is a learning sandbox.</span>
        <span>{backendStatus}</span>
      </footer>
      {showSettings && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
        >
          <div className="login-modal">
            <button
              className="modal-close"
              onClick={() => setShowSettings(false)}
              aria-label="Close"
            >
              ×
            </button>
            <span className="brand-mark large">⚙</span>
            <h2 id="settings-title">Room settings</h2>
            <p>
              These settings describe the active free collaboration path for
              this room.
            </p>
            <div className="settings-row">
              <span>Document model</span>
              <b>Yjs CRDT</b>
            </div>
            <div className="settings-row">
              <span>Backend</span>
              <b>{backendStatus}</b>
            </div>
            <div className="settings-row">
              <span>Room</span>
              <b>{roomName}</b>
            </div>
            <button
              className="primary-button full"
              onClick={() => setShowSettings(false)}
            >
              Done
            </button>
          </div>
        </div>
      )}
      {showLogin && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="login-title"
        >
          <div className="login-modal">
            <button
              className="modal-close"
              onClick={() => setShowLogin(false)}
              aria-label="Close"
            >
              ×
            </button>
            <span className="brand-mark large">◒</span>
            <h2 id="login-title">Join this room</h2>
            <p>
              Use your email to connect this demo to Supabase Auth. Without
              credentials, the demo keeps your local identity as Asha Menon.
            </p>
            <label>
              Email address
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
              />
            </label>
            <button
              className="primary-button full"
              onClick={signIn}
              disabled={!email.includes("@")}
            >
              Continue with email
            </button>
            {loginStatus && <small className="modal-note">{loginStatus}</small>}{" "}
            {!loginStatus && (
              <small className="modal-note">
                No email is sent in demo mode.
              </small>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
