"use client";
import { useEffect, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { LoadingScreen } from "../../components/LoadingScreen";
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
  const userId = user?.id;
  const previousUser = useRef(userId);
  const [selection, setSelection] = useState<{
    userId: string;
    room: Snapshot;
  } | null>(null);
  const room = selection?.userId === userId ? selection?.room : null;
  const [accessPassword, setAccessPassword] = useState("");
  const [inviteError, setInviteError] = useState("");
  const queryClient = useQueryClient();
  useEffect(() => {
    if (previousUser.current !== userId) {
      setSelection(null);
      setAccessPassword("");
      queryClient.clear();
      previousUser.current = userId;
    }
  }, [userId, queryClient]);
  useEffect(() => {
    if (
      authLoading ||
      recovering ||
      !supabase ||
      !userId ||
      typeof window === "undefined"
    )
      return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("inviteToken");
    if (!token) return;
    let cancelled = false;
    setInviteError("");
    (async () => {
      try {
        const snapshot = await acceptInvitation(supabase, userId, token);
        if (!cancelled) {
          setInviteError("");
          setSelection({ userId, room: snapshot });
          window.history.replaceState({}, "", "/");
        }
      } catch (error) {
        if (!cancelled) setInviteError(errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, recovering, supabase, userId]);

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
          setSelection({ userId: user.id, room: nextRoom });
          setAccessPassword(password);
        }}
      />
    );
  return (
    <Workspace
      key={room.id}
      user={user}
      room={room}
      accessPassword={accessPassword}
      onLeave={() => {
        setSelection(null);
        setAccessPassword("");
      }}
    />
  );
}
