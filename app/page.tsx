"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "../lib/supabase";
import {
  connectToLocalRoom,
  replaceRoomText,
  type RoomConnection,
} from "../lib/yjs-room";

const starter = `A quiet room for better thinking\n\nWe are using this document to learn how collaborative editing works. Type into the page, open a second browser tab, and watch the local document state stay in sync.\n\nThe useful idea is simple: each person makes small changes to their own local copy. A CRDT merges those changes without asking one central server to decide who was right.\n\nNext, we can connect this editor to Supabase Auth for identity and a realtime provider for shared updates.`;
const collaborators = [
  { initials: "AM", name: "Asha Menon", color: "coral" },
  { initials: "RK", name: "Rohan Kapoor", color: "mint" },
  { initials: "You", name: "Your local copy", color: "blue" },
];
const roomName = "quiet-room";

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
  const [mounted, setMounted] = useState(false);
  const [loginStatus, setLoginStatus] = useState("");
  const roomRef = useRef<RoomConnection | null>(null);

  useEffect(() => {
    const local =
      window.localStorage.getItem(`syncroom:${roomName}`) ?? starter;
    roomRef.current = connectToLocalRoom(roomName, local, setContent);
    setMounted(true);
    return () => roomRef.current?.disconnect();
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (mounted) setSaved(true);
  }, [mounted, content]);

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
            <button className="nav-item active">
              <Icon>▤</Icon> Documents <span className="count">3</span>
            </button>
            <button className="nav-item">
              <Icon>⌁</Icon> Shared with me
            </button>
            <button className="nav-item">
              <Icon>☆</Icon> Starred
            </button>
          </nav>
          <div className="sidebar-label learn-label">In this demo</div>
          <div className="concept-note">
            <span className="concept-icon">⟁</span>
            <div>
              <b>CRDT simulation</b>
              <p>Edits persist in this browser so you can study the flow.</p>
            </div>
          </div>
          <div className="sidebar-bottom">
            <button className="nav-item">
              <Icon>?</Icon> Help center
            </button>
            <button className="nav-item">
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
              {saved ? "Saved locally" : "Saving"}
            </span>
          </div>
          <div className="document-layout">
            <article className="document-card">
              <div
                className="document-toolbar"
                role="toolbar"
                aria-label="Document formatting"
              >
                <select aria-label="Text style" defaultValue="Normal">
                  <option>Normal</option>
                  <option>Heading 1</option>
                  <option>Heading 2</option>
                </select>
                <span className="toolbar-divider" />
                <button
                  title="Bold"
                  onClick={() => document.execCommand("bold")}
                >
                  <b>B</b>
                </button>
                <button
                  title="Italic"
                  onClick={() => document.execCommand("italic")}
                >
                  <i>I</i>
                </button>
                <button
                  title="Underline"
                  onClick={() => document.execCommand("underline")}
                >
                  <u>U</u>
                </button>
                <span className="toolbar-divider" />
                <button title="Bullet list">☷</button>
                <button title="Add link">↗</button>
                <span className="toolbar-spacer" />
                <span className="zoom">100%</span>
                <button title="More actions">•••</button>
              </div>
              <div className="paper-wrap">
                <div className="paper-meta">
                  PRIVATE NOTE <span>•</span> YJS CRDT ROOM
                </div>
                <h1>Quiet room notes</h1>
                <textarea
                  aria-label="Document content"
                  value={content}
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
                  <span className="green-check">✓</span> All changes synced
                </span>
              </div>
            </article>
            <aside className="right-rail">
              <div className="rail-header">
                <div>
                  <b>Room activity</b>
                  <small>3 people can edit</small>
                </div>
                <button className="close-rail" aria-label="More activity">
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
                  Comments <span>2</span>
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
                  <div className="comment">
                    <span className="avatar avatar-coral small">AM</span>
                    <div>
                      <b>Asha Menon</b>
                      <time>2 min ago</time>
                      <p>
                        Should we use this paragraph to explain why a CRDT is
                        useful?
                      </p>
                      <button className="reply">Reply</button>
                    </div>
                  </div>
                  <div className="comment">
                    <span className="avatar avatar-mint small">RK</span>
                    <div>
                      <b>Rohan Kapoor</b>
                      <time>just now</time>
                      <p>
                        Yes. Keep it concrete and show the merge in two tabs.
                      </p>
                      <button className="reply">Reply</button>
                    </div>
                  </div>
                  <button className="comment-button">＋ Add a comment</button>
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
        <section className="learn-panel">
          <div>
            <span className="eyebrow">The learning map</span>
            <h2>Four pieces, one shared document.</h2>
            <p>
              Start with the local editor, then swap each piece for its
              production version.
            </p>
          </div>
          <div className="map-grid">
            <div className="map-card">
              <span className="map-number">01</span>
              <b>Editor</b>
              <p>
                The textarea is the writing surface. Yjs keeps its shared text
                model separate from the UI.
              </p>
            </div>
            <div className="map-card">
              <span className="map-number">02</span>
              <b>Yjs document</b>
              <p>
                A shared Y.Text holds operations instead of one giant string.
                Each change has a client identity.
              </p>
            </div>
            <div className="map-card">
              <span className="map-number">03</span>
              <b>CRDT merge</b>
              <p>
                Concurrent inserts resolve deterministically, so both people
                converge on the same result.
              </p>
            </div>
            <div className="map-card">
              <span className="map-number">04</span>
              <b>Supabase</b>
              <p>
                Auth gives each collaborator an identity. A websocket provider
                carries Yjs updates.
              </p>
            </div>
          </div>
        </section>
      )}

      <footer className="footer">
        <span>Syncroom is a learning sandbox.</span>
        <span>Yjs CRDT room active in this browser.</span>
      </footer>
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
