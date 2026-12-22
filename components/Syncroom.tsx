"use client";

import dynamic from "next/dynamic";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useRoom } from "../lib/use-room";
import { Files } from "./Files";
import { InvitationEmail } from "./InvitationEmail";
import { DeviceReport } from "./DeviceReport";

const VersionHistory = dynamic(() => import("./VersionHistory"), {
  ssr: false,
});
const Editor = dynamic(() => import("./Editor"), {
  ssr: false,
  loading: () => <div className="sr-empty">Loading editor…</div>,
});
type User = { id: string; email: string; name: string; hosted?: boolean };
type Summary = {
  id: string;
  title: string;
  role: "owner" | "editor" | "viewer";
  updatedAt: string;
};
type Room = Summary & {
  members: (User & { role: string })[];
  changelog: { id: string; name: string; action: string; created_at: string }[];
};

async function request<T>(action: string, data: object = {}): Promise<T> {
  const res = await fetch("/api/local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...data, action }),
  });
  const result = await res.json();
  if (!res.ok || result.error)
    throw new Error(result.error || "Could not complete this request.");
  return result;
}

function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    run,
    alert: error && (
      <p role="alert" className="sr-error">
        {error}
      </p>
    ),
  };
}

function FileIcon() {
  return (
    <svg width="32" height="38" viewBox="0 0 32 38" aria-hidden="true">
      <path
        d="M1 4Q1 0 5 0H20L31 11V34Q31 38 27 38H5Q1 38 1 34Z"
        fill="#2368df"
      />
      <path d="M20 0V9Q20 11 22 11H31" fill="#a6ceff" />
      <path stroke="white" strokeWidth="2" d="M8 17H24M8 22H24M8 27H19" />
    </svg>
  );
}

function Brand() {
  return (
    <a className="sr-brand" href="/">
      <FileIcon />
      Syncroom
    </a>
  );
}

function Avatar({ name, color }: { name: string; color?: string }) {
  return (
    <span className="sr-avatar" style={{ backgroundColor: color }} title={name}>
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="sr-modal"
      aria-labelledby="modal-title"
      onCancel={close}
    >
      <div className="sr-row">
        <h2 id="modal-title">{title}</h2>
        <button className="sr-close" aria-label="Close" onClick={close}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}

function Account({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const { run, busy, alert } = useTask();
  return (
    <>
      <button
        className="sr-account"
        aria-label="Account"
        title={user.email}
        onClick={() => setOpen(true)}
      >
        <Avatar name={user.name} />
      </button>
      {open && (
        <Modal title="Account" close={() => setOpen(false)}>
          <strong>{user.name}</strong>
          <p>{user.email}</p>
          {alert}
          <button
            className="sr-secondary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const result = await request<{
                  revocationUnconfirmed?: boolean;
                }>("logout", { expectedActorId: user.id });
                history.replaceState(
                  null,
                  "",
                  result.revocationUnconfirmed ? "/#local-signout" : "/",
                );
                location.reload();
              })
            }
          >
            Sign out
          </button>
        </Modal>
      )}
    </>
  );
}

function PasswordRecovery({ back }: { back?: () => void }) {
  const reset = !back;
  const [sent, setSent] = useState(false);
  const { busy, run, alert } = useTask();
  return (
    <main className="sr-auth">
      <section className="sr-auth-main">
        <Brand />
        <form
          className="sr-fields"
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            run(async () => {
              if (reset) {
                const password = fields.get("password");
                if (password !== fields.get("confirm"))
                  throw new Error("The passwords do not match.");
                await request("resetPassword", { password });
                history.replaceState(null, "", "/#password-changed");
                location.reload();
              } else {
                await request("recover", { email: fields.get("email") });
                setSent(true);
              }
            });
          }}
        >
          <h1>
            {reset
              ? "Choose a new password"
              : sent
                ? "Check your email"
                : "Reset your password"}
          </h1>
          {reset ? (
            <>
              <label>
                New password
                <input
                  type="password"
                  name="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={256}
                  placeholder="At least 8 characters"
                />
              </label>
              <label>
                Confirm new password
                <input
                  type="password"
                  name="confirm"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={256}
                />
              </label>
            </>
          ) : sent ? (
            <p role="status">
              If an account matches that email, you’ll receive a reset link.
              Open it in this browser.
            </p>
          ) : (
            <label>
              Email
              <input
                type="email"
                name="email"
                autoComplete="email"
                required
                maxLength={254}
              />
            </label>
          )}
          {alert}
          {!sent && (
            <button className="sr-primary" disabled={busy}>
              {busy
                ? "Please wait…"
                : reset
                  ? "Update password"
                  : "Send reset link"}
            </button>
          )}
          <button
            className="sr-link"
            type="button"
            disabled={busy}
            onClick={() => {
              if (back) return back();
              run(async () => {
                await request("logout");
                location.replace("/");
              });
            }}
          >
            Back to sign in
          </button>
        </form>
      </section>
    </main>
  );
}

function Auth({
  showDrafts,
  invite,
  hosted,
  callbackError,
}: {
  invite: boolean;
  hosted: boolean;
  callbackError: boolean;
  showDrafts: boolean;
}) {
  const [signup, setSignup] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [verification, setVerification] = useState("");
  const { busy, run, alert } = useTask();
  const next = location.pathname + location.search;
  if (hosted && forgot)
    return <PasswordRecovery back={() => setForgot(false)} />;
  return (
    <main className="sr-auth">
      <section className="sr-auth-main">
        <Brand />
        <form
          className="sr-fields"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const fields = Object.fromEntries(new FormData(form));
            run(async () => {
              const result = await request<{ verificationRequired?: boolean }>(
                signup ? "signup" : "login",
                hosted ? { ...fields, next } : fields,
              );
              if (result.verificationRequired) {
                setVerification(String(fields.email));
                form.reset();
                setSignup(false);
                return;
              }
              location.reload();
            });
          }}
        >
          <div>
            <h1>{signup ? "Create your account" : "Welcome back"}</h1>
            <p>
              {hosted && invite
                ? "Use the email address that received this invitation."
                : invite
                  ? "Sign in or create an account to accept your invitation."
                  : signup
                    ? "Start writing with your team."
                    : "Sign in to access your documents."}
            </p>
          </div>
          {hosted && location.hash === "#password-changed" && (
            <p role="status">
              Password updated. Sign in with your new password.
            </p>
          )}
          {hosted && location.hash === "#local-signout" && (
            <div role="alert" className="sr-error">
              Signed out in this browser. Supabase couldn’t confirm that the
              session was revoked.
            </div>
          )}
          {verification ? (
            <div role="status">
              <strong>Check your email</strong>
              <p>
                Open the confirmation link sent to {verification} in this
                browser. If you verified on another device, sign in here.
              </p>
            </div>
          ) : (
            callbackError && (
              <div role="alert" className="sr-error">
                We couldn’t finish signing you in. If your email is verified,
                sign in below. Otherwise, reopen your link in the browser where
                you started.
              </div>
            )
          )}
          {hosted && (
            <button
              className="sr-secondary"
              type="button"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const { url } = await request<{ url: string }>("google", {
                    next,
                  });
                  location.assign(url);
                })
              }
            >
              Continue with Google
            </button>
          )}
          {signup && (
            <label>
              Name
              <input
                name="name"
                autoComplete="name"
                required
                maxLength={80}
                placeholder="Your name"
              />
            </label>
          )}
          <label>
            Email
            <input
              type="email"
              name="email"
              required
              autoComplete="email"
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              name="password"
              minLength={hosted && !signup ? 1 : 8}
              maxLength={256}
              autoComplete={signup ? "new-password" : "current-password"}
              required
              placeholder={
                signup ? "At least 8 characters" : "Enter your password"
              }
            />
          </label>
          {alert}
          <button disabled={busy} className="sr-primary">
            {busy ? "Please wait…" : signup ? "Create account" : "Sign in"}
          </button>
          {hosted && !signup && (
            <button
              type="button"
              className="sr-link"
              disabled={busy}
              onClick={() => setForgot(true)}
            >
              Forgot password?
            </button>
          )}
          <div className="sr-switch">
            {signup ? "Already have an account?" : "New to Syncroom?"}{" "}
            <button
              type="button"
              className="sr-link"
              disabled={busy}
              onClick={() => {
                setSignup(!signup);
                setVerification("");
              }}
            >
              {signup ? "Sign in" : "Create account"}
            </button>
          </div>
          {showDrafts && (
            <small>
              <a href="/about">About Syncroom</a> ·{" "}
              <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a>
            </small>
          )}
        </form>
      </section>
      <aside aria-hidden="true" className="sr-scene">
        <div className="sr-sheet">
          <div className="sr-row">
            <FileIcon /> <span>Design notes</span>
            <Avatar name="Mia" />
            <Avatar name="Alex" color="#ab4c17" />
          </div>
          <h2>
            Summer <mark>field guide</mark>
            <i>Mia</i>
          </h2>
          <div className="sr-art">
            <svg viewBox="0 0 340 134" width="100%">
              <circle cx="254" cy="44" r="26" fill="#ffbd42" />
              <path fill="#81b5f7" d="M0 74Q64 12 132 71T340 60V134H0Z" />
              <path fill="#346ce0" d="M0 108Q38 126 124 82T340 102V134H0Z" />
              <path fill="#064d48" d="M0 90Q68 73 156 117T340 78V134H0Z" />
            </svg>
          </div>
          <div className="sr-lines" />
          <div className="sr-lines" />
          <div className="sr-lines">
            <i>Alex</i>
          </div>
        </div>
      </aside>
    </main>
  );
}

function urlFor(id: string) {
  return "/?room=" + encodeURIComponent(id);
}

function Dashboard({
  user,
  initialError,
}: {
  user: User;
  initialError: string;
}) {
  const [rooms, setRooms] = useState<Summary[]>();
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<"create" | "join" | null>(null);
  const [error, setError] = useState(initialError);
  const [queued, setQueued] = useState<string[]>([]);
  useEffect(() => {
    const prefix =
      (user.hosted ? "syncroom:supabase:outbox:" : "syncroom:outbox:") +
      user.id +
      ":";
    function refresh() {
      try {
        setQueued([
          ...new Set(
            Object.keys(localStorage)
              .filter((key) => key.startsWith(prefix))
              .map((key) => key.slice(prefix.length).split(":")[0]),
          ),
        ]);
      } catch {
        setError(
          "Cannot check pending edits. Restore storage access before switching devices.",
        );
      }
    }
    refresh();
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [user.id, user.hosted]);
  useEffect(() => {
    request<{ rooms: Summary[] }>("list", { expectedActorId: user.id })
      .then((res) => setRooms(res.rooms))
      .catch((e) => setError(e.message));
  }, [user.id]);
  const filtered = rooms?.filter((room) =>
    room.title.toLowerCase().includes(search.toLowerCase().trim()),
  );
  return (
    <main className="sr-home">
      <header className="sr-row">
        <Brand />
        <input
          type="search"
          aria-label="Search documents"
          placeholder="Search documents"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Account user={user} />
      </header>
      <section>
        {error && (
          <p className="sr-error" role="alert">
            {error}
          </p>
        )}
        <div className="sr-row">
          <h1>Documents</h1>
          <button className="sr-secondary" onClick={() => setModal("join")}>
            Join room
          </button>
          <button className="sr-primary" onClick={() => setModal("create")}>
            ＋ New document
          </button>
        </div>
        {queued.length > 0 && (
          <aside role="alert">
            Pending local edits in {queued.length} document(s). Reopen each with
            edit access and verify from another session. Keep this profile if
            access is missing.
            <ul>
              {queued.map((id) => {
                const room = rooms?.find((r) => r.id === id);
                return (
                  <li key={id}>
                    {room ? (
                      <a href={urlFor(id)}>{room.title}</a>
                    ) : (
                      "Document unavailable"
                    )}
                  </li>
                );
              })}
            </ul>
          </aside>
        )}
        {filtered?.length ? (
          <>
            <div className="sr-entry">
              <span>Name</span>
              <span>Access</span>
              <span>Last updated</span>
            </div>
            {filtered.map((room) => (
              <a key={room.id} className="sr-entry" href={urlFor(room.id)}>
                <strong>
                  <FileIcon />
                  <span>{room.title}</span>
                </strong>
                <span>{room.role}</span>
                <time>
                  {new Date(room.updatedAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </time>
              </a>
            ))}
          </>
        ) : (
          <div className="sr-empty">
            <FileIcon />
            <h2>
              {!rooms
                ? "Loading documents…"
                : search
                  ? "No matching documents"
                  : "No documents yet"}
            </h2>
            {rooms && !search && (
              <p>Create a document or join a room to get started.</p>
            )}
          </div>
        )}
      </section>
      {modal && (
        <RoomForm actorId={user.id} mode={modal} close={() => setModal(null)} />
      )}
    </main>
  );
}

function RoomForm({
  actorId,
  mode,
  close,
}: {
  actorId: string;
  mode: "create" | "join";
  close: () => void;
}) {
  const joining = mode === "join";
  const { run, alert, busy } = useTask();
  return (
    <Modal title={joining ? "Join room" : "New document"} close={close}>
      <form
        className="sr-fields"
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const code = String(fields.get("roomId") || "").trim();
          run(async () => {
            const token = code.includes("?invite=")
              ? new URL(code, location.origin).searchParams.get("invite")
              : null;
            const { room } = await request<{ room: Room }>(
              mode,
              token
                ? { token, expectedActorId: actorId }
                : {
                    expectedActorId: actorId,
                    ...(joining
                      ? { roomId: code }
                      : {
                          title:
                            String(fields.get("title")).trim() ||
                            "Untitled document",
                        }),
                    password: fields.get("password") || undefined,
                  },
            );
            location.assign(urlFor(room.id));
          });
        }}
      >
        {joining ? (
          <label>
            Room ID or invitation link
            <input name="roomId" required />
          </label>
        ) : (
          <label>
            Document title
            <input
              name="title"
              maxLength={120}
              placeholder="Untitled document"
            />
          </label>
        )}
        <label>
          Room password
          <input
            type="password"
            name="password"
            autoComplete="new-password"
            minLength={4}
            maxLength={256}
            placeholder={
              joining
                ? "Leave blank for invitation links"
                : "Optional · at least 4 characters"
            }
          />
        </label>
        {!joining && (
          <small>
            Set a password to let people join as editors with the room ID. Leave
            it blank to invite people by link only.
          </small>
        )}
        {alert}
        <button className="sr-primary" disabled={busy}>
          {joining ? "Join room" : "Create document"}
        </button>
      </form>
    </Modal>
  );
}
function Share({
  room,
  user,
  update,
}: {
  room: Room;
  user: User;
  update: (room: Room) => void;
}) {
  const [role, setRole] = useState("viewer");
  const [recipient, setRecipient] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [mailEnabled, setMailEnabled] = useState(false);
  const { busy, run, alert } = useTask();
  const owner = room.role === "owner";
  return (
    <>
      <p>
        Room ID <strong>{room.id}</strong>
      </p>
      {owner && (
        <form
          className="sr-fields"
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              setLink("");
              const { token, mailEnabled: available } = await request<{
                token: string;
                mailEnabled?: boolean;
              }>("invite", {
                expectedActorId: user.id,
                roomId: room.id,
                role,
                ...(user.hosted ? { email: recipient.trim() } : {}),
              });
              setMailEnabled(!!available);
              setCopied(false);
              setLink(
                location.origin + "/?invite=" + encodeURIComponent(token),
              );
            });
          }}
        >
          {user.hosted && (
            <label>
              Recipient email
              <input
                type="email"
                name="email"
                required
                disabled={busy}
                maxLength={254}
                placeholder="teammate@example.com"
                value={recipient}
                onChange={(e) => {
                  setRecipient(e.target.value);
                  setLink("");
                }}
              />
            </label>
          )}
          <div className="sr-row">
            <select
              aria-label="Invitation access"
              value={role}
              onChange={(e) => {
                setRole(e.target.value);
                setLink("");
              }}
              disabled={busy}
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </select>
            <button className="sr-primary" disabled={busy} type="submit">
              Create invite link
            </button>
          </div>
          {link && (
            <div className="sr-row">
              <input
                aria-label="Invitation link"
                value={link}
                readOnly
                onFocus={(event) => event.target.select()}
              />
              <button
                className="sr-secondary"
                type="button"
                onClick={() =>
                  run(async () => {
                    await navigator.clipboard.writeText(link);
                    setCopied(true);
                  })
                }
              >
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>
          )}
          {user.hosted && link && mailEnabled && (
            <InvitationEmail
              actorId={user.id}
              key={link}
              roomId={room.id}
              link={link}
            />
          )}
          <small>
            {user.hosted
              ? "Only the verified recipient can redeem this invitation within 24 hours. Share privately. Creating a new link for this address replaces the old one."
              : "Anyone with a link can use it once within 24 hours. Removing someone or changing them to viewer cancels all unused links."}
          </small>
        </form>
      )}
      {alert}
      <h3>People with access</h3>
      {room.members.map((member) => (
        <div key={member.id} className="sr-row sr-person">
          <Avatar name={member.name} />
          <div>
            {member.name}
            {member.id === user.id ? " (you)" : ""}
            <small>{member.email}</small>
          </div>
          {owner && member.role !== "owner" ? (
            <select
              aria-label={"Access for " + member.name}
              value={member.role}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.value;
                setLink("");
                if (
                  next === "remove" &&
                  !window.confirm("Remove access for " + member.name + "?")
                )
                  return;
                run(async () =>
                  update(
                    (
                      await request<{ room: Room }>("access", {
                        expectedActorId: user.id,
                        roomId: room.id,
                        userId: member.id,
                        role: next,
                      })
                    ).room,
                  ),
                );
              }}
            >
              <option value="editor">Editor</option>
              <option value="viewer">Viewer</option>
              <option value="remove">Remove</option>
            </select>
          ) : (
            <small>{member.role}</small>
          )}
        </div>
      ))}
    </>
  );
}

function Workspace({ initial, user }: { initial: Room; user: User }) {
  const [room, setRoom] = useState(initial);
  const { doc, peers, onCursor, status, error, role } = useRoom(room.id, user);
  const { busy, run, alert } = useTask();
  const [modal, setModal] = useState<
    "Share" | "Activity" | "Version history" | "Document details" | null
  >(null);
  const owner = room.role === "owner";
  const viewer = (role || room.role) === "viewer";
  const id = room.id;
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (!document.hidden)
        request<{ room: Room }>("room", {
          roomId: id,
          expectedActorId: user.id,
        })
          .then((data) => {
            if (active) setRoom(data.room);
          })
          .catch(() => {
            /* The sync hook handles connection failures. */
          });
    };
    const timer = setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    if (modal) refresh();
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [id, modal, user.id]);
  return (
    <main className="sr-work">
      <header className="sr-row sr-bar">
        <a href="/" aria-label="Back to documents" title="Back to documents">
          <FileIcon />
        </a>
        <div className="sr-name">
          <input
            key={room.title}
            aria-label="Document title"
            readOnly={!owner}
            maxLength={120}
            defaultValue={room.title}
            onKeyDown={(event) => {
              if (event.key === "Escape")
                event.currentTarget.value = room.title;
              if (["Enter", "Escape"].includes(event.key))
                event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const field = event.currentTarget;
              const title = field.value.trim() || room.title;
              field.value = title;
              if (owner && title !== room.title)
                run(async () => {
                  field.value = room.title;
                  setRoom(
                    (
                      await request<{ room: Room }>("rename", {
                        expectedActorId: user.id,
                        roomId: id,
                        title,
                      })
                    ).room,
                  );
                });
            }}
          />
          <div className="sr-meta">
            <button onClick={() => setModal("Document details")}>
              Details
            </button>
            <button onClick={() => setModal("Activity")}>Activity</button>
            <span role="status">
              {viewer ? "View only · " : ""}
              {status}
            </span>
          </div>
        </div>
        <div className="sr-peers">
          {peers.slice(0, 4).map((peer) => (
            <Avatar key={peer.clientId} name={peer.name} />
          ))}
          {peers.length > 4 && "+" + (peers.length - 4)}
        </div>
        <button className="sr-share" onClick={() => setModal("Share")}>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="2"
            fill="none"
            aria-hidden="true"
          >
            <rect x="5" y="10" width="14" height="11" rx="2" />
            <path d="M8 10V7a4 4 0 018 0v3" />
          </svg>
          Share
        </button>
        <Account user={user} />
      </header>
      {alert}
      {error && (
        <p className="sr-error" role="alert">
          {error}
        </p>
      )}
      {doc ? (
        <Editor
          doc={doc}
          user={user}
          readOnly={viewer}
          title={room.title}
          peers={peers}
          onHistory={viewer ? undefined : () => setModal("Version history")}
          onCursor={onCursor}
        />
      ) : (
        !error && <div className="sr-empty">Opening document…</div>
      )}
      {modal && (
        <Modal title={modal} close={() => setModal(null)}>
          {modal === "Version history" ? (
            viewer || !doc ? (
              <p>Edit access required.</p>
            ) : (
              <VersionHistory
                roomId={id}
                expectedActorId={user.id}
                saved={status === "Saved"}
                request={request}
                urlFor={urlFor}
              />
            )
          ) : modal === "Share" ? (
            <Share room={room} user={user} update={setRoom} />
          ) : modal === "Activity" ? (
            <>
              <h3>Online now</h3>
              <p>
                {[user.name + " (you)", ...peers.map((p) => p.name)].join(", ")}
              </p>
              <h3>Recent activity</h3>
              {room.changelog.map((change) => (
                <p key={change.id}>
                  <strong>{change.name}</strong> {change.action}
                  <small>{new Date(change.created_at).toLocaleString()}</small>
                </p>
              ))}
              {!room.changelog.length && <p>No activity recorded yet.</p>}
            </>
          ) : (
            <>
              <h3>{room.title}</h3>
              <p>
                Room ID <strong>{id}</strong>
              </p>
              <p>Your access · {room.role}</p>
              <details>
                <summary>Offline recovery</summary>
                <DeviceReport
                  user={user}
                  roomId={id}
                  unsafe={
                    !doc ||
                    /keep tab open|local draft|saving|check local edits|not saved/i.test(
                      status,
                    )
                  }
                />
              </details>
              {user.hosted && (
                <Files
                  actorId={user.id}
                  roomId={id}
                  writable={!viewer && !!doc}
                />
              )}
              <details>
                <summary>How does live editing work?</summary>
                <p>
                  Yjs records each edit as a small update. When two people type
                  at once, their browsers merge the updates into the same
                  document. The save status shows when the server has received
                  your changes.
                </p>
              </details>
              {alert}
              <div className="sr-row">
                <a href="/">All documents</a>
                <button
                  className="sr-secondary sr-danger"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        owner
                          ? "Permanently delete this document for everyone?"
                          : "Leave this room? You’ll need access to rejoin.",
                      )
                    )
                      run(async () => {
                        await request(owner ? "delete" : "leave", {
                          expectedActorId: user.id,
                          roomId: id,
                        });
                        location.replace("/");
                      });
                  }}
                >
                  {owner ? "Delete document" : "Leave room"}
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </main>
  );
}

export default function Syncroom({
  showDrafts = true,
}: {
  showDrafts?: boolean;
}) {
  const [state, setState] = useState<{
    user: User | null;
    invite?: boolean;
    hosted?: boolean;
    callbackError?: boolean;
    recovery?: boolean;
    room?: Room;
    error?: string;
  }>();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    async function open() {
      const params = new URLSearchParams(location.search);
      const fragment = new URLSearchParams(location.hash.slice(1));
      // Current PKCE callbacks exchange codes at /api/auth/callback only.
      if (
        [params, fragment].some(
          (part) =>
            part.getAll("type").includes("recovery") ||
            [
              "code",
              "access_token",
              "refresh_token",
              "error",
              "error_code",
              "error_description",
            ].some((key) => part.has(key)),
        )
      ) {
        history.replaceState(null, "", "/");
        setState({
          user: null,
          error:
            "This older sign-in or recovery link cannot be used here. Sign in again or request a new link.",
        });
        return;
      }
      if (params.has("inviteToken")) {
        history.replaceState(null, "", "/");
        setState({
          user: null,
          error:
            "This older invitation cannot be used here. Ask the owner for a new link. Existing members can reopen Syncroom from the home page.",
        });
        return;
      }
      const token = params.get("invite");
      const roomId = params.get("room");
      const session = await request<{
        user: User | null;
        backend?: string;
        recovery?: boolean;
      }>("session");
      const hosted = session.backend === "supabase";
      if (hosted && session.recovery)
        return setState({ user: null, recovery: true });
      const user = session.user ? { ...session.user, hosted } : null;
      const callbackError = hosted && params.has("authError");
      if (callbackError && user) {
        history.replaceState(null, "", "/");
        return setState({
          user,
          error:
            "Sign-in failed. Check your current account before reopening the link.",
        });
      }
      if (callbackError) {
        params.delete("authError");
        history.replaceState(
          null,
          "",
          params.size ? "/?" + params.toString() : "/",
        );
      }
      if (!user || (!token && !roomId))
        return setState({ user, invite: !!token, hosted, callbackError });
      try {
        const { room } = await request<{ room: Room }>(
          token ? "join" : "room",
          { expectedActorId: user.id, ...(token ? { token } : { roomId }) },
        );
        if (token) history.replaceState(null, "", urlFor(room.id));
        setState({ user, room });
      } catch (e) {
        setState({
          user,
          error: e instanceof Error ? e.message : "Could not open document.",
        });
      }
    }
    open().catch((error) =>
      setState({
        user: null,
        error:
          error instanceof Error &&
          error.message.startsWith("Open Syncroom at ")
            ? error.message
            : "Could not connect to Syncroom. Please reload.",
      }),
    );
  }, []);
  if (!state) return <div className="sr-empty">Opening Syncroom…</div>;
  if (state.recovery) return <PasswordRecovery />;
  if (!state.user)
    return state.error ? (
      <div className="sr-empty">
        <p role="alert">{state.error}</p>
        <button type="button" onClick={() => location.replace("/")}>
          Open Syncroom
        </button>
      </div>
    ) : (
      <Auth
        showDrafts={showDrafts}
        invite={!!state.invite}
        hosted={!!state.hosted}
        callbackError={!!state.callbackError}
      />
    );
  return state.room ? (
    <Workspace initial={state.room} user={state.user} />
  ) : (
    <Dashboard user={state.user} initialError={state.error || ""} />
  );
}
