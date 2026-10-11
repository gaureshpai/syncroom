"use client";
import { useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { Badge, Button, Card, Input, Label } from "../../components/ui";
import { siteUrl } from "../../lib/site-url";
import { errorMessage } from "../rooms/api";

export function AuthScreen({
  unavailable = false,
  callbackError = "",
}: {
  unavailable?: boolean;
  callbackError?: string;
}) {
  // Auth actions run in the browser and use its actual origin. Server render
  // must not invent a localhost redirect or require invitation configuration.
  const authRedirectUrl =
    typeof window === "undefined" ? "" : siteUrl(window.location.origin);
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
    if (!supabase || busy || !email.includes("@") || password.length < 8)
      return;
    setBusy(true);
    setStatus("");
    try {
      const result = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (!result.error) {
        setStatus("Signed in.");
        return;
      }
      if (
        result.error.message.toLowerCase().includes("invalid login credentials")
      ) {
        const created = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: authRedirectUrl },
        });
        if (created.error) throw created.error;
        if (created.data.session) {
          setStatus("Signed in.");
          return;
        }
        const isNewUser = (created.data.user?.identities?.length ?? 0) > 0;
        if (isNewUser) {
          setSentEmail(email.trim());
          setSecondsLeft(300);
          return;
        }
      }
      setStatus(result.error.message);
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function resetPassword() {
    if (!supabase || !email.includes("@")) {
      setStatus("Enter your email address first.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim(),
        { redirectTo: `${authRedirectUrl}/?type=recovery` },
      );
      if (error) throw error;
      setStatus("Check your inbox for a password reset link.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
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
        {callbackError && (
          <p role="alert" className="inline-error">
            {callbackError}
          </p>
        )}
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
