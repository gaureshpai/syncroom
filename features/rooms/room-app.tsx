"use client";
import { useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { LoadingScreen } from "../auth/loading-screen";
import { AuthScreen } from "../auth/auth-screen";
import { RoomLobby } from "./room-lobby";
import { Workspace } from "../workspace/workspace";
import { useAuthSession } from "../auth/use-auth-session";
import { RecoveryScreen } from "../auth/recovery-screen";
import { errorMessage } from "./api";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { acceptInvitation } from "./invitation";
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
  const {
    user,
    loading: authLoading,
    error: authError,
    recovering,
    finishRecovery,
  } = useAuthSession(supabase);
  const [room, setRoom] = useState<Snapshot | null>(null);
  const [accessPassword, setAccessPassword] = useState("");
  const [inviteError, setInviteError] = useState("");
  const queryClient = useQueryClient();
  useEffect(() => {
    setRoom(null);
    setAccessPassword("");
    queryClient.clear();
  }, [user?.id, queryClient]);
  useEffect(() => {
    if (!supabase || !user || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("inviteToken");
    if (!token) return;
    let cancelled = false;
    (async () => {
      try {
        const snapshot = await acceptInvitation(supabase, user.id, token);
        if (!cancelled) {
          setRoom(snapshot);
          window.history.replaceState({}, "", "/");
        }
      } catch (error) {
        if (!cancelled) setInviteError(errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, user?.id]);

  if (authLoading) return <LoadingScreen label="Checking your sign in" />;
  if (!supabase) return <AuthScreen unavailable />;
  if (!user) return <AuthScreen callbackError={authError} />;
  if (recovering) return <RecoveryScreen onDone={finishRecovery} />;
  if (!room)
    return (
      <RoomLobby
        user={user}
        notice={inviteError || authError}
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
