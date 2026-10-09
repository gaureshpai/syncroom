"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { AuthChangeEvent, Session, User } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "../lib/supabase";
import {
  connectToRoom,
  replaceRoomTitle,
  replaceRoomText,
  type RoomConnection,
} from "../lib/yjs-room";
import { Badge, Button, Card, Input, Label } from "../components/ui";

type Room = { id: string; title: string; role: "owner" | "member" };
type Member = { id: string; email: string; role: string; joined_at: string };
type Change = {
  id: string;
  action: string;
  email: string;
  details: Record<string, string>;
  created_at: string;
};
type Snapshot = Room & { members: Member[]; changelog: Change[] };

function initials(email: string) {
  return email
    .split("@")[0]
    .split(/[._-]/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
function displayName(email: string) {
  return email.split("@")[0].replace(/[._-]/g, " ");
}
function makeCode(length: number) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    (value) => alphabet[value % alphabet.length],
  ).join("");
}
function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
function Icon({ children }: { children: React.ReactNode }) {
  return (
    <span className="icon" aria-hidden="true">
      {children}
    </span>
  );
}
const authRedirectUrl = "https://syncroom-omega.vercel.app";

export default function Home() {
  const supabase = getSupabaseBrowserClient();
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [room, setRoom] = useState<Snapshot | null>(null);
  const [accessPassword, setAccessPassword] = useState("");

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      if (code) {
        await supabase.auth.exchangeCodeForSession(code);
        params.delete("code");
        window.history.replaceState(
          {},
          "",
          `${window.location.pathname}${params.toString() ? `?${params}` : ""}`,
        );
      }
      const { data } = await supabase.auth.getSession();
      if (!cancelled) {
        setUser(data.session?.user ?? null);
        setAuthLoading(false);
      }
    })().catch(() => {
      if (!cancelled) setAuthLoading(false);
    });
    const { data } = supabase.auth.onAuthStateChange(
      (_event: AuthChangeEvent, session: Session | null) => {
        setUser(session?.user ?? null);
        if (!session) {
          setRoom(null);
          setAccessPassword("");
        }
      },
    );
    return () => {
      cancelled = true;
      data.subscription.unsubscribe();
    };
  }, [supabase]);
  useEffect(() => {
    if (!supabase || !user || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("inviteToken");
    if (!token) return;
    let cancelled = false;
    (async () => {
      const { data: accepted, error } = await supabase.rpc(
        "accept_room_invite",
        { p_token: token },
      );
      if (cancelled || error || !accepted) return;
      const { data: snapshot } = await supabase.rpc("get_room_snapshot", {
        p_room_id: (accepted as Room).id,
      });
      if (!cancelled && snapshot) {
        setRoom(snapshot as Snapshot);
        window.history.replaceState({}, "", "/");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, user]);

  if (authLoading) return <LoadingScreen label="Checking your sign in" />;
  if (!supabase) return <AuthScreen unavailable />;
  if (!user) return <AuthScreen />;
  if (!room)
    return (
      <RoomLobby
        user={user}
        onRoom={(nextRoom, password) => {
          setRoom(nextRoom);
          setAccessPassword(password);
        }}
      />
    );
  return (
    <Workspace
      user={user}
      room={room}
      accessPassword={accessPassword}
      onRefresh={setRoom}
      onLeave={() => {
        setRoom(null);
        setAccessPassword("");
      }}
    />
  );
}

function LoadingScreen({ label }: { label: string }) {
  return (
    <main className="auth-screen">
      <div className="auth-card loading-card">
        <span className="brand-mark">◒</span>
        <p>{label}</p>
      </div>
    </main>
  );
}

function AuthScreen({ unavailable = false }: { unavailable?: boolean }) {
  const supabase = getSupabaseBrowserClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentEmail, setSentEmail] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(300);
  useEffect(() => {
    if (!sentEmail) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sentEmail]);
  async function submitAuth(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || !email.includes("@") || password.length < 8) return;
    setBusy(true);
    setStatus("");
    const result = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    setBusy(false);
    if (!result.error) {
      setStatus("Signed in.");
      return;
    }

    if (
      result.error.message.toLowerCase().includes("invalid login credentials")
    ) {
      setBusy(true);
      const created = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: { emailRedirectTo: authRedirectUrl },
      });
      setBusy(false);
      const isNewUser = (created.data.user?.identities?.length ?? 0) > 0;
      if (!created.error && isNewUser && !created.data.session) {
        setSentEmail(email.trim());
        setSecondsLeft(300);
        return;
      }
    }

    setStatus(result.error.message);
  }
  async function resetPassword() {
    if (!supabase || !email.includes("@")) {
      setStatus("Enter your email address first.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: authRedirectUrl,
    });
    setBusy(false);
    setStatus(
      error ? error.message : "Check your inbox for a password reset link.",
    );
  }
  return (
    <main className="auth-screen">
      <Card className="auth-card">
        <span className="brand-mark">◒</span>
        <span className="eyebrow">Private collaborative rooms</span>
        <h1>Sign in before you start a room.</h1>
        <p className="auth-intro">
          Create your account once, verify your email once, and use your
          password for future sign ins. Your identity protects room membership.
        </p>
        {unavailable ? (
          <p className="inline-error">
            Supabase is not configured for this deployment. Add the public URL
            and publishable key before signing in.
          </p>
        ) : sentEmail ? (
          <div className="email-wait" aria-live="polite">
            <Badge>One time setup</Badge>
            <h2>Check your inbox once</h2>
            <p>
              We sent a secure setup link to <b>{sentEmail}</b>. After you use
              it, sign in with your password instead of requesting a new link.
            </p>
            <div
              className="countdown"
              role="timer"
              aria-label={`${secondsLeft} seconds remaining`}
            >
              {String(Math.floor(secondsLeft / 60)).padStart(2, "0")}:
              {String(secondsLeft % 60).padStart(2, "0")}
            </div>
            <p className="inline-note">
              The link opens Syncroom at{" "}
              {authRedirectUrl.replace("https://", "")}.
            </p>
            <Button
              variant="ghost"
              type="button"
              onClick={() => setSentEmail("")}
            >
              Use a different email
            </Button>
          </div>
        ) : (
          <>
            <form onSubmit={submitAuth}>
              <Label htmlFor="email">Email address</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                required
              />
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 8 characters"
                minLength={8}
                required
              />
              <Button
                className="full"
                type="submit"
                disabled={busy || !email.includes("@") || password.length < 8}
              >
                {busy ? "Working" : "Sign in"}
              </Button>
              {status && (
                <p
                  className={
                    status.includes("Check") ? "inline-note" : "inline-error"
                  }
                >
                  {status}
                </p>
              )}
            </form>
            <div className="auth-secondary-actions">
              <Button
                variant="ghost"
                type="button"
                onClick={resetPassword}
                disabled={busy}
              >
                Forgot password?
              </Button>
            </div>
          </>
        )}
        <p className="auth-footnote">
          Your session stays cached in this browser. Email verification is only
          required when creating an account or resetting a password.
        </p>
      </Card>
    </main>
  );
}

function RoomLobby({
  user,
  onRoom,
}: {
  user: User;
  onRoom: (room: Snapshot, password: string) => void;
}) {
  const supabase = getSupabaseBrowserClient();
  const [mode, setMode] = useState<"create" | "join">("create");
  const [title, setTitle] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function loadRoom(roomId: string, passwordForRoom: string) {
    if (!supabase) return;
    const { data, error: snapshotError } = await supabase.rpc(
      "get_room_snapshot",
      { p_room_id: roomId },
    );
    if (snapshotError) {
      setError(snapshotError.message);
      return;
    }
    onRoom(data as Snapshot, passwordForRoom);
  }
  async function createRoom(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError("");
    const nextPassword = makeCode(12);
    const nextCode = makeCode(8);
    const { data, error: rpcError } = await supabase.rpc("create_room", {
      p_room_id: nextCode,
      p_title: title.trim(),
      p_password: nextPassword,
    });
    if (rpcError) setError(rpcError.message);
    else await loadRoom((data as Room).id, nextPassword);
    setBusy(false);
  }
  async function joinRoom(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError("");
    const { data, error: rpcError } = await supabase.rpc("join_room", {
      p_room_id: roomCode.trim().toLowerCase(),
      p_password: password,
    });
    if (rpcError) setError(rpcError.message);
    else await loadRoom((data as Room).id, password);
    setBusy(false);
  }
  async function signOut() {
    await supabase?.auth.signOut();
  }
  return (
    <main className="lobby-screen">
      <header className="lobby-header">
        <a className="brand" href="/">
          <span className="brand-mark">◒</span> syncroom
        </a>
        <span className="signed-in">Signed in as {user.email}</span>
        <button className="ghost-button" onClick={signOut}>
          Sign out
        </button>
      </header>
      <section className="lobby-content">
        <span className="eyebrow">Your rooms</span>
        <h1>Start a private room for real collaboration.</h1>
        <p className="lobby-intro">
          Every room has an owner, a password, authenticated members, a live Yjs
          document and a changelog backed by Supabase.
        </p>
        <div className="room-choice">
          <button
            className={mode === "create" ? "choice active" : "choice"}
            onClick={() => {
              setMode("create");
              setError("");
            }}
          >
            Create a room
          </button>
          <button
            className={mode === "join" ? "choice active" : "choice"}
            onClick={() => {
              setMode("join");
              setError("");
            }}
          >
            Join a room
          </button>
        </div>
        <div className="room-card">
          {mode === "create" ? (
            <form onSubmit={createRoom}>
              <h2>Create a room</h2>
              <p>
                We generate a room code and a password. Save both before sharing
                them.
              </p>
              <Label htmlFor="room-title">Room name</Label>
              <Input
                id="room-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Research notes"
                minLength={2}
                maxLength={80}
                required
              />
              <Button className="full" type="submit" disabled={busy}>
                {busy ? "Creating room" : "Create private room"}
              </Button>
            </form>
          ) : (
            <form onSubmit={joinRoom}>
              <h2>Join a room</h2>
              <p>
                Use the eight character room code and password shared by the
                room owner.
              </p>
              <Label htmlFor="room-code">Room code</Label>
              <Input
                id="room-code"
                value={roomCode}
                onChange={(event) =>
                  setRoomCode(event.target.value.toLowerCase())
                }
                placeholder="abcdefgh"
                minLength={8}
                maxLength={8}
                required
              />
              <Label htmlFor="room-password">Room password</Label>
              <Input
                id="room-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Room password"
                required
              />
              <Button className="full" type="submit" disabled={busy}>
                {busy ? "Checking access" : "Join private room"}
              </Button>
            </form>
          )}
          {error && <p className="inline-error">{error}</p>}
        </div>
      </section>
    </main>
  );
}

function Workspace({
  user,
  room,
  accessPassword,
  onRefresh,
  onLeave,
}: {
  user: User;
  room: Snapshot;
  accessPassword: string;
  onRefresh: (room: Snapshot) => void;
  onLeave: () => void;
}) {
  const supabase = getSupabaseBrowserClient();
  const [content, setContent] = useState("");
  const [titleDraft, setTitleDraft] = useState(room.title);
  const [roomStatus, setRoomStatus] = useState<
    "connecting" | "connected" | "synced" | "disconnected" | "error"
  >("connecting");
  const [saved, setSaved] = useState(false);
  const [panel, setPanel] = useState<"changelog" | "members">("changelog");
  const [showLearn, setShowLearn] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteStatus, setInviteStatus] = useState("");
  const [inviteBusy, setInviteBusy] = useState(false);
  const roomRef = useRef<RoomConnection | null>(null);
  const titleRef = useRef(room.title);
  const editTimer = useRef<number | undefined>(undefined);
  const wordCount = useMemo(
    () => (content.trim() ? content.trim().split(/\s+/).length : 0),
    [content],
  );

  useEffect(() => {
    if (!supabase) return;
    const connection = connectToRoom(
      room.id,
      "",
      (nextContent) =>
        setContent((currentContent) =>
          currentContent === nextContent ? currentContent : nextContent,
        ),
      (status) => {
        setRoomStatus(status);
      },
      room.title,
      (nextTitle) => {
        titleRef.current = nextTitle;
        setTitleDraft(nextTitle);
      },
      setSaved,
    );
    roomRef.current = connection;
    return () => {
      if (editTimer.current) window.clearTimeout(editTimer.current);
      connection.disconnect();
      roomRef.current = null;
    };
  }, [room.id, supabase]);

  useEffect(() => {
    titleRef.current = room.title;
    setTitleDraft(room.title);
  }, [room.id]);

  async function refresh() {
    if (!supabase) return;
    const { data, error } = await supabase.rpc("get_room_snapshot", {
      p_room_id: room.id,
    });
    if (!error && data) onRefresh(data as Snapshot);
  }
  function recordEdit(nextContent: string) {
    if (!supabase) return;
    if (editTimer.current) window.clearTimeout(editTimer.current);
    editTimer.current = window.setTimeout(async () => {
      await supabase.rpc("record_room_event", {
        p_room_id: room.id,
        p_action: "document_edited",
        p_details: {
          words: String(
            nextContent.trim() ? nextContent.trim().split(/\s+/).length : 0,
          ),
        },
      });
      await refresh();
    }, 900);
  }
  function saveTitle() {
    const nextTitle = titleDraft.trim();
    if (!roomRef.current || roomStatus !== "synced") return;
    if (nextTitle.length < 2 || nextTitle.length > 80) {
      setTitleDraft(titleRef.current);
      return;
    }
    if (nextTitle !== titleRef.current) {
      titleRef.current = nextTitle;
      replaceRoomTitle(roomRef.current, nextTitle);
      void supabase?.rpc("record_room_event", {
        p_room_id: room.id,
        p_action: "room_renamed",
        p_details: { title: nextTitle },
      });
    }
  }
  async function copyInvite() {
    await navigator.clipboard?.writeText(
      "Join my Syncroom room. Code: " +
        room.id +
        ". Password: " +
        accessPassword +
        ".",
    );
    setShowShare(true);
  }
  async function sendInvite(event: React.FormEvent) {
    event.preventDefault();
    const emails = Array.from(
      new Set(
        inviteEmail
          .split(/[\s,;]+/)
          .map((value) => value.trim().toLowerCase())
          .filter((value) => value.includes("@")),
      ),
    );
    if (!supabase || emails.length === 0) return;
    setInviteBusy(true);
    setInviteStatus("");
    const { data: sessionData } = await supabase.auth.getSession();
    let sent = 0;
    const failed: string[] = [];
    for (const email of emails) {
      const response = await fetch("/api/invites/email", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${sessionData.session?.access_token ?? ""}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ roomId: room.id, email }),
      });
      const result = (await response.json()) as { error?: string };
      if (response.ok) sent += 1;
      else failed.push(`${email}: ${result.error ?? "could not send"}`);
    }
    setInviteStatus(
      failed.length === 0
        ? `${sent} invite${sent === 1 ? "" : "s"} sent.`
        : `${sent} sent. ${failed.join("; ")}`,
    );
    if (failed.length === 0) setInviteEmail("");
    await refresh();
    setInviteBusy(false);
  }
  async function signOut() {
    await supabase?.auth.signOut();
    onLeave();
  }
  function formatSelection(marker: string) {
    const textarea = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Document content"]',
    );
    if (!textarea || !roomRef.current || roomStatus !== "synced") return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = content.slice(start, end) || "text";
    const next =
      content.slice(0, start) + marker + selected + marker + content.slice(end);
    replaceRoomText(roomRef.current, next);
    setContent(next);
    recordEdit(next);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/">
          <span className="brand-mark">◒</span> syncroom
        </a>
        <div className="room-label">
          <span className="live-dot" /> {titleDraft}{" "}
          <span className="room-id">{room.id}</span>
        </div>
        <div className="top-actions">
          <button className="ghost-button" onClick={() => setShowLearn(true)}>
            <Icon>◈</Icon> Learn the stack
          </button>
          <button className="primary-button" onClick={copyInvite}>
            <Icon>↗</Icon> Share room
          </button>
          <button
            className="avatar avatar-you"
            onClick={signOut}
            aria-label="Sign out"
          >
            {initials(user.email ?? "you")}
          </button>
        </div>
      </header>
      <div className="workspace">
        <aside className="sidebar" aria-label="Workspace navigation">
          <div className="workspace-switcher">
            <span className="workspace-icon">
              {initials(user.email ?? "you")}
            </span>
            <span>
              <b>{displayName(user.email ?? "Your room")}</b>
              <small>
                {room.role === "owner" ? "Room owner" : "Room member"}
              </small>
            </span>
          </div>
          <div className="sidebar-label">Room</div>
          <nav>
            <button
              className="nav-item active"
              onClick={() => setPanel("changelog")}
            >
              <Icon>▤</Icon> Changelog
            </button>
            <button className="nav-item" onClick={() => setPanel("members")}>
              <Icon>⌁</Icon> Members{" "}
              <span className="count">{room.members.length}</span>
            </button>
          </nav>
          <div className="sidebar-label learn-label">Room transport</div>
          <div className="concept-note">
            <span className="concept-icon">⟁</span>
            <div>
              <b>Yjs CRDT room</b>
              <p>
                WebSocket updates merge through Yjs and persist to Supabase
                Postgres.
              </p>
            </div>
          </div>
          <div className="sidebar-bottom">
            <button className="nav-item" onClick={() => setShowLearn(true)}>
              <Icon>?</Icon> How it works
            </button>
            <button className="nav-item" onClick={() => setShowShare(true)}>
              <Icon>↗</Icon> Room access
            </button>
          </div>
        </aside>
        <section className="content-area" id="editor">
          <div className="breadcrumbs">
            <span>Room</span>
            <span>/</span>
            <b>{room.title}</b>
            <span className="save-state">
              <span className={saved ? "save-dot" : "save-dot saving"} />{" "}
              {roomStatus === "synced"
                ? saved
                  ? "Saved in Supabase"
                  : "Sync ready"
                : roomStatus === "error"
                  ? "Persistence unavailable"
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
                <Badge>Shared Y.Text</Badge>
                <span className="toolbar-divider" />
                <button
                  title="Bold marker"
                  onClick={() => formatSelection("**")}
                >
                  <b>B</b>
                </button>
                <button
                  title="Italic marker"
                  onClick={() => formatSelection("*")}
                >
                  <i>I</i>
                </button>
                <button
                  title="Underline marker"
                  onClick={() => formatSelection("__")}
                >
                  <u>U</u>
                </button>
                <span className="toolbar-spacer" />
                <span className="zoom">CRDT room</span>
              </div>
              <div className="paper-wrap">
                <div className="paper-meta">
                  PRIVATE ROOM <span>•</span> YJS CRDT DOCUMENT
                </div>
                <input
                  className="document-title"
                  aria-label="Project name"
                  value={titleDraft}
                  maxLength={80}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onBlur={saveTitle}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                />
                <p className="editor-hint">
                  {roomStatus === "synced"
                    ? "Start typing. Other members will see Yjs updates in real time."
                    : "The document unlocks after Supabase persistence is ready."}
                </p>
                <textarea
                  aria-label="Document content"
                  value={content}
                  disabled={roomStatus !== "synced"}
                  placeholder="Write the first line in this shared document."
                  onChange={(event) => {
                    setContent(event.target.value);
                    setSaved(false);
                    if (roomRef.current)
                      replaceRoomText(roomRef.current, event.target.value);
                    recordEdit(event.target.value);
                  }}
                  spellCheck
                />
              </div>
              <div className="document-footer">
                <span>{wordCount} words</span>
                <span>
                  Shared with {room.members.length} member
                  {room.members.length === 1 ? "" : "s"}
                </span>
                <span className="footer-spacer" />
                <span>
                  {roomStatus === "synced" ? (
                    <>
                      <span className="green-check">✓</span> Yjs state persisted
                    </>
                  ) : (
                    "Waiting for Supabase persistence"
                  )}
                </span>
              </div>
            </article>
            <aside className="right-rail">
              <div className="rail-header">
                <div>
                  <b>{panel === "changelog" ? "Changelog" : "Members"}</b>
                  <small>
                    {panel === "changelog"
                      ? room.changelog.length +
                        " recorded event" +
                        (room.changelog.length === 1 ? "" : "s")
                      : room.members.length +
                        " authenticated member" +
                        (room.members.length === 1 ? "" : "s")}
                  </small>
                </div>
                <button
                  className="close-rail"
                  aria-label="Refresh room data"
                  onClick={refresh}
                >
                  ↻
                </button>
              </div>
              <div className="tabs">
                <button
                  className={panel === "changelog" ? "tab active" : "tab"}
                  onClick={() => setPanel("changelog")}
                >
                  Changelog
                </button>
                <button
                  className={panel === "members" ? "tab active" : "tab"}
                  onClick={() => setPanel("members")}
                >
                  Members
                </button>
              </div>
              {panel === "members" ? (
                <div className="comments">
                  {room.members.length === 0 ? (
                    <p className="empty-state">No members yet.</p>
                  ) : (
                    room.members.map((member) => (
                      <div className="presence" key={member.id}>
                        <span className="avatar avatar-blue small">
                          {initials(member.email)}
                        </span>
                        <span>
                          <b>{displayName(member.email)}</b>
                          <small>
                            {member.role} · {formatTime(member.joined_at)}
                          </small>
                        </span>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div className="activity-list">
                  {room.changelog.length === 0 ? (
                    <p className="empty-state">No room activity yet.</p>
                  ) : (
                    room.changelog.map((entry) => (
                      <p key={entry.id}>
                        <b>{displayName(entry.email)}</b>{" "}
                        {entry.action === "room_created"
                          ? "created this room"
                          : entry.action === "member_joined"
                            ? "joined the room"
                            : "edited the document"}
                        <time>{formatTime(entry.created_at)}</time>
                      </p>
                    ))
                  )}
                </div>
              )}
            </aside>
          </div>
        </section>
      </div>
      <footer className="footer">
        <span>Authenticated room · Yjs CRDT · Supabase Realtime</span>
        <button className="footer-link" onClick={signOut}>
          Sign out
        </button>
      </footer>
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
              aria-label="Close"
            >
              ×
            </button>
            <span className="eyebrow">Live architecture</span>
            <h2 id="learn-title">What happens when you type</h2>
            <p className="learn-intro">
              This room is not a mock document. The textarea writes to a shared
              Y.Text, Yjs encodes a CRDT update, Supabase Realtime carries it
              over a WebSocket, and Supabase Postgres stores the latest state.
            </p>
            <div className="map-grid">
              <div className="map-card">
                <span className="map-number">01</span>
                <b>Authenticated room</b>
                <p>
                  Supabase Auth identifies each member. The room password is
                  checked inside a database function and its hash is never
                  returned.
                </p>
              </div>
              <div className="map-card">
                <span className="map-number">02</span>
                <b>Yjs document</b>
                <p>
                  Each browser owns a Y.Doc and shared Y.Text. Local edits
                  become binary updates with a client identity.
                </p>
              </div>
              <div className="map-card">
                <span className="map-number">03</span>
                <b>CRDT transport</b>
                <p>
                  SupabaseProvider broadcasts updates over Realtime WebSockets.
                  Concurrent edits merge without a central winner.
                </p>
              </div>
              <div className="map-card">
                <span className="map-number">04</span>
                <b>Persistent state</b>
                <p>
                  SupabasePersistence upserts the encoded Yjs state into the
                  room row. The editor stays locked if persistence fails.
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
      {showShare && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="share-title"
        >
          <div className="login-modal">
            <button
              className="modal-close"
              onClick={() => setShowShare(false)}
              aria-label="Close"
            >
              ×
            </button>
            <span className="brand-mark large">↗</span>
            <h2 id="share-title">Share room access</h2>
            <p>
              Add as many people as you need. Separate email addresses with
              commas, spaces, or new lines; each person receives a secure invite
              and joins this room after authentication.
            </p>
            <form onSubmit={sendInvite}>
              <Label htmlFor="invite-email">Add people</Label>
              <Input
                id="invite-email"
                type="text"
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="person@example.com, teammate@example.com"
                required
              />
              <Button className="full" type="submit" disabled={inviteBusy}>
                {inviteBusy ? "Sending invites" : "Send invites"}
              </Button>
            </form>
            {inviteStatus && (
              <p
                className={
                  inviteStatus.includes("sent") ? "inline-note" : "inline-error"
                }
              >
                {inviteStatus}
              </p>
            )}
            <div className="share-members">
              <b>People with access</b>
              {room.members.map((member) => (
                <div className="presence" key={member.id}>
                  <span className="avatar avatar-blue small">
                    {initials(member.email)}
                  </span>
                  <span>
                    <b>{displayName(member.email)}</b>
                    <small>{member.role}</small>
                  </span>
                </div>
              ))}
            </div>
            <div className="credential-row">
              <span>Room code</span>
              <code>{room.id}</code>
            </div>
            {accessPassword && (
              <div className="credential-row">
                <span>Room password</span>
                <code>{accessPassword}</code>
              </div>
            )}
            {accessPassword && (
              <Button variant="secondary" className="full" onClick={copyInvite}>
                Copy room code and password
              </Button>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
