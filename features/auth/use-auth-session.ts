import { finishGoogle } from "./google";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { errorMessage } from "../rooms/api";
import { consumeAuthCallback } from "./session";

export function useAuthSession(client: SupabaseClient | null) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [recovering, setRecovering] = useState(false);
  useEffect(() => {
    if (!client) {
      setLoading(false);
      return;
    }
    let cancelled = false,
      revision = 0;
    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      revision += 1;
      setUser(session?.user ?? null);
      // A valid later auth event supersedes an earlier callback failure.
      if (
        session?.user &&
        (event === "SIGNED_IN" || event === "PASSWORD_RECOVERY")
      )
        setError("");
      if (event === "PASSWORD_RECOVERY") setRecovering(true);
      if (!session) setRecovering(false);
    });
    void (async () => {
      try {
        const code = new URL(location.href).searchParams.get("code");
        const recovery = await consumeAuthCallback(
          client,
          window.location.href,
          (url) => window.history.replaceState({}, "", url),
        );
        const beforeSession = revision;
        const result = await client.auth.getSession();
        if (result.error) throw result.error;
        if (!cancelled) {
          finishGoogle(
            Boolean(
              code &&
                !recovery &&
                result.data.session &&
                beforeSession === revision,
            ),
          );
          if (beforeSession === revision)
            setUser(result.data.session?.user ?? null);
          if (recovery && result.data.session) setRecovering(true);
        }
      } catch (error) {
        if (!cancelled) {
          finishGoogle(false);
          setError(errorMessage(error));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      data.subscription.unsubscribe();
    };
  }, [client]);
  return {
    user,
    loading,
    error,
    recovering,
    finishRecovery: () => setRecovering(false),
  };
}
