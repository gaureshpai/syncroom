"use client";
import { useState } from "react";
import type { User } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { Button, Input, Label } from "../../components/ui";
import { RoomApi, errorMessage } from "./api";
import type { Snapshot } from "./types";
import { makeCode } from "./presentation";

export function RoomLobby({
  user,
  onRoom,
  notice,
}: {
  user: User;
  notice?: string;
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
    const snapshot = await new RoomApi(supabase).snapshot(roomId);
    onRoom(snapshot, passwordForRoom);
  }
  async function createRoom(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || busy) return;
    setBusy(true);
    setError("");
    try {
      const nextPassword = makeCode(12);
      const created = await new RoomApi(supabase).create(
        makeCode(8),
        title,
        nextPassword,
      );
      await loadRoom(created.id, nextPassword);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function joinRoom(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || busy) return;
    setBusy(true);
    setError("");
    try {
      const joined = await new RoomApi(supabase).join(roomCode, password);
      await loadRoom(joined.id, password);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    try {
      const result = await supabase?.auth.signOut();
      if (result?.error) throw result.error;
    } catch (error) {
      setError(errorMessage(error));
    }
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
          {(error || notice) && (
            <p role="alert" className="inline-error">
              {error || notice}
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
