"use client";
import { useEffect, useState } from "react";
import {
  AuthFrame,
  EmailDivider,
  GoogleLabel,
} from "../../components/auth-frame";
import { getSupabaseBrowserClient } from "../../lib/supabase";
import { errorMessage } from "../rooms/api";
import { googleOrigin, startGoogle } from "./google";

type Mode = "login" | "signup" | "reset";

export function AuthScreen({
  unavailable = false,
  callbackError = "",
}: {
  unavailable?: boolean;
  callbackError?: string;
}) {
  const supabase = getSupabaseBrowserClient();
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(callbackError);
  const [busy, setBusy] = useState<"google" | "email" | null>(null);
  const [sent, setSent] = useState(false);
  const signup = mode === "signup";
  const reset = mode === "reset";
  const canonical =
    typeof window === "undefined"
      ? null
      : googleOrigin(process.env.NEXT_PUBLIC_SITE_URL, location.origin);
  useEffect(() => {
    setError(callbackError);
  }, [callbackError]);
  useEffect(() => {
    const resume = () => setBusy(null);
    window.addEventListener("pageshow", resume);
    return () => window.removeEventListener("pageshow", resume);
  }, []);
  function change(next: Mode) {
    setMode(next);
    setSent(false);
    setPassword("");
    setError("");
  }
  async function google() {
    if (!supabase || busy) return;
    setBusy("google");
    setError("");
    try {
      await startGoogle(supabase);
    } catch {
      setBusy(null);
      setError("Couldn’t start Google sign-in. Try again or use email.");
    }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || busy) return;
    setBusy("email");
    setError("");
    const address = email.trim();
    try {
      if (reset) {
        const result = await supabase.auth.resetPasswordForEmail(address, {
          redirectTo: location.origin + "/?type=recovery",
        });
        if (result.error) throw result.error;
        setSent(true);
      } else if (signup) {
        const result = await supabase.auth.signUp({
          email: address,
          password,
          options: { emailRedirectTo: location.origin },
        });
        if (result.error) throw result.error;
        if (!result.data.session) {
          setPassword("");
          setSent(true);
        }
      } else {
        const result = await supabase.auth.signInWithPassword({
          email: address,
          password,
        });
        if (result.error) throw result.error;
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  return (
    <AuthFrame>
      <form
        className="sr-fields"
        onSubmit={submit}
        aria-labelledby="auth-title"
      >
        <div>
          <h1 id="auth-title">
            {sent
              ? "Check your email"
              : reset
                ? "Reset your password"
                : signup
                  ? "Create your account"
                  : "Welcome back"}
          </h1>
          {!sent && !unavailable && (
            <p>
              {reset
                ? "Enter your account email to receive a reset link."
                : signup
                  ? "Create a shared document and invite your team."
                  : "Sign in to continue to your documents."}
            </p>
          )}
        </div>
        {unavailable ? (
          <p role="alert" className="sr-error">
            Supabase is not configured for this deployment. Add the public URL
            and publishable key before signing in.
          </p>
        ) : sent ? (
          <p role="status">
            {reset
              ? "If your email matches an account, we’ll send a password reset link."
              : "Check your inbox for a confirmation link. If you already have an account, sign in instead."}{" "}
            Open the link in this browser.
          </p>
        ) : (
          <>
            {!reset &&
              (canonical && canonical === location.origin ? (
                <>
                  <button
                    type="button"
                    className="sr-secondary"
                    onClick={google}
                    disabled={!!busy}
                  >
                    {busy === "google" ? "Opening Google…" : <GoogleLabel />}
                  </button>
                  <EmailDivider />
                </>
              ) : canonical ? (
                <a
                  href={canonical + "/"}
                  className="sr-secondary"
                  referrerPolicy="no-referrer"
                >
                  Use Google on {new URL(canonical).hostname}
                </a>
              ) : (
                <p role="status">
                  Google sign-in needs the primary Syncroom address. You can
                  still use email.
                </p>
              ))}
            <label htmlFor="email">
              Email address
              <input
                type="email"
                id="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </label>
            {!reset && (
              <div className="sr-password">
                <label htmlFor="password">Password</label>
                {!signup && (
                  <button
                    className="sr-link"
                    type="button"
                    disabled={!!busy}
                    onClick={() => change("reset")}
                  >
                    Forgot password?
                  </button>
                )}
                <input
                  type="password"
                  id="password"
                  autoComplete={signup ? "new-password" : "current-password"}
                  required
                  minLength={signup ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    signup ? "At least 8 characters" : "Enter your password"
                  }
                />
              </div>
            )}
            {error && (
              <p role="alert" className="sr-error">
                {error}
              </p>
            )}
            <button type="submit" className="sr-primary" disabled={!!busy}>
              {busy === "email"
                ? "Please wait…"
                : reset
                  ? "Send reset link"
                  : signup
                    ? "Create account"
                    : "Sign in"}
            </button>
          </>
        )}
        {!unavailable && (
          <div className="sr-switch">
            {!sent &&
              !reset &&
              (signup ? "Already have an account? " : "New to Syncroom? ")}
            <button
              type="button"
              className="sr-link"
              disabled={!!busy}
              onClick={() =>
                change(!sent && mode === "login" ? "signup" : "login")
              }
            >
              {sent || reset
                ? "Back to sign in"
                : signup
                  ? "Sign in"
                  : "Create account"}
            </button>
          </div>
        )}
      </form>
    </AuthFrame>
  );
}
