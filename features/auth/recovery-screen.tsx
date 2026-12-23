import { useState } from "react";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { AuthFrame } from "../../components/auth-frame";
import { errorMessage } from "../rooms/api";

export function RecoveryScreen({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const client = getSupabaseBrowserClient();
    if (!client || busy || password.length < 8) return;
    setBusy(true);
    setError("");
    try {
      const result = await client.auth.updateUser({ password });
      if (result.error) throw result.error;
      onDone();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame>
      <form className="sr-fields" onSubmit={submit}>
        <h1>Choose a new password</h1>
        <label htmlFor="new-password">New password</label>
        <input
          id="new-password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button
          className="sr-primary"
          type="submit"
          disabled={busy || password.length < 8}
        >
          {busy ? "Updating" : "Update password"}
        </button>
        {error && (
          <p role="alert" className="inline-error">
            {error}
          </p>
        )}
      </form>
    </AuthFrame>
  );
}
