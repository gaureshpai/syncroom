"use client";
import type { User } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Icon, Input, Label } from "../../components/ui";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { replaceRoomText, replaceRoomTitle } from "../../lib/yjs-room";
import { deliverInvites, inviteEmails } from "../invites/client";
import { errorMessage, RoomApi } from "../rooms/api";
import { displayName, formatTime, initials } from "../rooms/presentation";
import { roomKey, useRoomSnapshot } from "../rooms/queries";
import type { Snapshot } from "../rooms/types";
import { downloadTextDocument } from "./document-export";
import { DocumentSearch } from "./document-search";
import { useCollaborativeRoom } from "./use-collaborative-room";

export function Workspace({
  user,
  room: initialRoom,
  accessPassword,
  onLeave,
}: {
  user: User;
  room: Snapshot;
  accessPassword: string;
  onLeave: () => void;
}) {
  const supabase = getSupabaseBrowserClient();
  const queryClient = useQueryClient();
  const snapshotQuery = useRoomSnapshot(user.id, initialRoom, supabase);
  const room = snapshotQuery.data;
  const [activityErrors, setActivityErrors] = useState<
    Partial<Record<"edit" | "rename" | "signout" | "leave", string>>
  >({});
  const [editorError, setEditorError] = useState("");
  const [downloadStatus, setDownloadStatus] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const activityError = Object.values(activityErrors).filter(Boolean).join(" ");
  const renameOutstanding = useRef(0);
  const renameVersion = useRef(0);
  const renameQueue = useRef<Promise<void>>(Promise.resolve());
  const renameFailure = useRef("");
  const editVersion = useRef(0);
  const pendingEdit = useRef<{ version: number; words: string } | undefined>(
    undefined,
  );
  const editRequest = useRef<
    { version: number; promise: Promise<void> } | undefined
  >(undefined);
  const editTimer = useRef<number | undefined>(undefined);
  const inviteRequest = useRef<Promise<boolean> | undefined>(undefined);
  const {
    content,
    setContent,
    titleDraft,
    setTitleDraft,
    roomStatus,
    saved,
    setSaved,
    roomRef,
    titleRef,
  } = useCollaborativeRoom(room.id, room.title, () =>
    Boolean(
      renameOutstanding.current ||
        renameFailure.current ||
        pendingEdit.current ||
        editRequest.current ||
        inviteRequest.current,
    ),
  );
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const [panel, setPanel] = useState<"changelog" | "members">("changelog");
  const [showLearn, setShowLearn] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteStatus, setInviteStatus] = useState("");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const wordCount = useMemo(
    () => (content.trim() ? content.trim().split(/\s+/).length : 0),
    [content],
  );

  useEffect(
    () => () => {
      if (editTimer.current) window.clearTimeout(editTimer.current);
    },
    [],
  );
  function downloadText() {
    setDownloadError("");
    setDownloadStatus("");
    try {
      downloadTextDocument(titleRef.current, content);
      setDownloadStatus(
        "Download requested. Includes current local text; shared save status is unchanged.",
      );
    } catch (error) {
      setDownloadError(`Download could not start: ${errorMessage(error)}`);
    }
  }
  async function refresh() {
    await queryClient.invalidateQueries({
      queryKey: roomKey(user.id, room.id),
    });
  }
  function reportActivity(
    operation: "edit" | "rename" | "signout" | "leave",
    message: string,
  ) {
    setActivityErrors((current) => ({ ...current, [operation]: message }));
  }
  async function flushEditActivity() {
    if (editTimer.current) window.clearTimeout(editTimer.current);
    editTimer.current = undefined;
    // Await an already-started event instead of submitting the same event twice.
    while (supabase) {
      // Another drainer can start the next event before this await resumes.
      // Recheck both the in-flight request and pending payload every iteration.
      if (editRequest.current) {
        const request = editRequest.current;
        try {
          await request.promise;
        } catch (error) {
          // A failed old event must not strand a newer debounced edit.
          // The current event still requires explicit retry on failure.
          if (editVersion.current <= request.version) throw error;
        }
        continue;
      }
      if (!pendingEdit.current) return;
      const event = pendingEdit.current;
      pendingEdit.current = undefined;
      const request = (async () => {
        try {
          await new RoomApi(supabase).record(room.id, "document_edited", {
            words: event.words,
          });
          if (event.version === editVersion.current) reportActivity("edit", "");
          // A failed snapshot refresh must not turn an acknowledged event into
          // a pending event and cause it to be appended again.
          void refresh().catch(() => {});
        } catch (error) {
          if (
            !pendingEdit.current ||
            pendingEdit.current.version < event.version
          )
            pendingEdit.current = event;
          if (event.version === editVersion.current)
            reportActivity("edit", errorMessage(error));
          throw error;
        }
      })();
      const inFlight = { version: event.version, promise: request };
      editRequest.current = inFlight;
      try {
        await request;
      } catch (error) {
        if (editVersion.current <= event.version) throw error;
      } finally {
        if (editRequest.current === inFlight) editRequest.current = undefined;
      }
    }
  }
  function recordEdit(nextContent: string) {
    if (!supabase) return;
    const version = ++editVersion.current;
    pendingEdit.current = {
      version,
      words: String(
        nextContent.trim() ? nextContent.trim().split(/\s+/).length : 0,
      ),
    };
    if (editTimer.current) window.clearTimeout(editTimer.current);
    editTimer.current = window.setTimeout(() => {
      void flushEditActivity().catch(() => {});
    }, 900);
  }
  function saveTitle() {
    const nextTitle = titleDraft.trim();
    if (!roomRef.current || roomStatus !== "synced" || signingOut) return;
    if (nextTitle.length < 2 || nextTitle.length > 80) {
      setTitleDraft(titleRef.current);
      return;
    }
    if (nextTitle !== titleRef.current || renameFailure.current) {
      titleRef.current = nextTitle;
      replaceRoomTitle(roomRef.current, nextTitle);
      if (supabase) {
        const version = ++renameVersion.current;
        renameOutstanding.current++;
        // Ordering the requests also orders their database writes. Callback
        // version guards alone cannot stop an older RPC overwriting the title.
        renameQueue.current = renameQueue.current
          .then(() =>
            new RoomApi(supabase).record(room.id, "room_renamed", {
              title: nextTitle,
            }),
          )
          .then(() => {
            if (version === renameVersion.current) {
              renameFailure.current = "";
              reportActivity("rename", "");
            }
            // Snapshot reads own their query error state and must not delay
            // subsequent writes or the signout drain.
            void refresh().catch(() => {});
          })
          .catch((error) => {
            if (version === renameVersion.current) {
              renameFailure.current = errorMessage(error);
              reportActivity("rename", renameFailure.current);
            }
          })
          .finally(() => {
            renameOutstanding.current--;
          });
      }
    }
  }
  async function copyInvite() {
    setShowShare(true);
    if (!accessPassword) return;
    try {
      if (!navigator.clipboard)
        throw new Error(
          "Clipboard access is unavailable. Copy the credentials below.",
        );
      await navigator.clipboard.writeText(
        `Join my Syncroom room. Code: ${room.id}. Password: ${accessPassword}.`,
      );
      setInviteStatus("Room credentials copied.");
    } catch (error) {
      setInviteStatus(errorMessage(error));
    }
  }
  async function sendInvite(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || inviteRequest.current || signingOut) return;
    setInviteBusy(true);
    setInviteStatus("");
    const request = (async () => {
      try {
        const emails = inviteEmails(inviteEmail);
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        const { sent, failed } = await deliverInvites(
          room.id,
          emails,
          data.session?.access_token ?? "",
        );
        setInviteStatus(
          failed.length
            ? `${sent} sent. ${failed.join("; ")}`
            : `${sent} invite${sent === 1 ? "" : "s"} sent.`,
        );
        if (!failed.length) setInviteEmail("");
        // Delivery results are final even if a later snapshot refresh fails.
        void refresh().catch(() => {});
        return failed.length === 0;
      } catch (error) {
        setInviteStatus(errorMessage(error));
        return false;
      }
    })();
    inviteRequest.current = request;
    try {
      await request;
    } finally {
      if (inviteRequest.current === request) inviteRequest.current = undefined;
      setInviteBusy(false);
    }
  }
  async function leaveWorkspace(clearSession: boolean) {
    if (signingOut) return;
    setSigningOut(true);
    const action = clearSession ? "signing out" : "leaving the room";
    try {
      const invitations = inviteRequest.current;
      if (invitations && !(await invitations)) {
        setShowShare(true);
        throw new Error(
          "Some invitations were not confirmed. Review the delivery results before leaving.",
        );
      }
      if (roomRef.current && !(await roomRef.current.flush()))
        throw new Error(`Changes could not be saved. Retry before ${action}.`);
      await renameQueue.current;
      if (renameFailure.current)
        throw new Error(
          `Room title could not be recorded. Retry the rename before ${action}.`,
        );
      try {
        await flushEditActivity();
      } catch {
        throw new Error(
          `Edit activity could not be recorded. Retry before ${action}.`,
        );
      }
      // Peers can enqueue durable updates while the rename queue is draining.
      // Acknowledging the earlier snapshot does not acknowledge those updates.
      if (roomRef.current && !(await roomRef.current.flush()))
        throw new Error(`Changes could not be saved. Retry before ${action}.`);
      if (clearSession) {
        const result = await supabase?.auth.signOut();
        if (result?.error) throw result.error;
      }
      onLeave();
    } catch (error) {
      reportActivity(clearSession ? "signout" : "leave", errorMessage(error));
    } finally {
      setSigningOut(false);
    }
  }
  const signOut = () => leaveWorkspace(true);
  function formatSelection(marker: string) {
    const textarea = editorRef.current;
    if (!textarea || !roomRef.current || roomStatus !== "synced" || signingOut)
      return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = content.slice(start, end) || "text";
    const next =
      content.slice(0, start) + marker + selected + marker + content.slice(end);
    changeContent(next);
  }
  function changeContent(next: string) {
    if (!roomRef.current || roomStatus !== "synced" || signingOut) return;
    try {
      // Validate before changing either the Y.Doc or the rendered value.
      replaceRoomText(roomRef.current, next);
      setContent(next);
      setSaved(false);
      setEditorError("");
      recordEdit(next);
    } catch (error) {
      setEditorError(errorMessage(error));
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a
          className="brand"
          href="/"
          aria-disabled={signingOut}
          onClick={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            void leaveWorkspace(false);
          }}
        >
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
            disabled={signingOut}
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
                <button
                  onClick={downloadText}
                  disabled={signingOut || (!content && roomStatus !== "synced")}
                  title="Download current text, including unsaved edits"
                >
                  Download text
                </button>
                <span className="zoom">CRDT room</span>
              </div>
              <DocumentSearch
                content={content}
                editorRef={editorRef}
                disabled={roomStatus !== "synced" || signingOut}
              />
              <div className="paper-wrap">
                <div className="paper-meta">
                  PRIVATE ROOM <span>•</span> YJS CRDT DOCUMENT
                </div>
                <input
                  className="document-title"
                  aria-label="Project name"
                  disabled={roomStatus !== "synced" || signingOut}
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
                  ref={editorRef}
                  aria-label="Document content"
                  value={content}
                  disabled={roomStatus !== "synced" || signingOut}
                  placeholder="Write the first line in this shared document."
                  onChange={(event) => {
                    changeContent(event.target.value);
                  }}
                  spellCheck
                />
                {editorError && <p role="alert">{editorError}</p>}
                {downloadStatus && <p role="status">{downloadStatus}</p>}
                {downloadError && <p role="alert">{downloadError}</p>}
              </div>
              <div className="document-footer">
                <span>{wordCount} words</span>
                <span>
                  Shared with {room.members.length} member
                  {room.members.length === 1 ? "" : "s"}
                </span>
                <span className="footer-spacer" />
                <span>
                  {roomStatus === "synced" && saved ? (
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
              {(snapshotQuery.error || activityError) && (
                <p className="inline-error" role="alert">
                  {activityError || errorMessage(snapshotQuery.error)}
                </p>
              )}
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
                            : entry.action === "invite_sent"
                              ? "sent an invitation"
                              : entry.action === "room_renamed"
                                ? "renamed the room"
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
        <button className="footer-link" onClick={signOut} disabled={signingOut}>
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
              over a WebSocket on a private channel, and an authenticated
              endpoint validates immutable updates before appending them to
              Supabase Postgres.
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
                  RoomPersistence sends updates through the authenticated
                  updates endpoint. The server validates each update before
                  appending it to yjs_updates. Existing yjs_documents snapshots
                  are read-only legacy seeds; saved means the update was
                  acknowledged, and editing stays locked until the append path
                  is ready.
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
              <Button
                className="full"
                type="submit"
                disabled={inviteBusy || signingOut}
              >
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
