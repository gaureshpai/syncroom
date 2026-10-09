"use client";
import { useEffect, useState } from "react";
import type { AuthChangeEvent, Session, User } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { LoadingScreen } from "../auth/loading-screen";
import { AuthScreen } from "../auth/auth-screen";
import { RoomLobby } from "./room-lobby";
import { Workspace } from "../workspace/workspace";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RoomApi } from "./api";
import type { Snapshot } from "./types";

export function RoomApp() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <RoomApplication />
    </QueryClientProvider>
  );
}

function RoomApplication() {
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
      try {
        const api = new RoomApi(supabase);
        const accepted = await api.acceptInvite(token);
        const snapshot = await api.snapshot(accepted.id);
        if (!cancelled) {
          setRoom(snapshot);
          window.history.replaceState({}, "", "/");
        }
      } catch {
        /* Invitation errors are surfaced by the auth lifecycle follow-up. */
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
      onLeave={() => {
        setRoom(null);
        setAccessPassword("");
      }}
    />
  );
}
