"use client";
import { useEffect, useState } from "react";
import { LoadingScreen } from "./LoadingScreen";
import styles from "./LoadingScreen.module.css";

// Room links intentionally use full navigations to isolate editor sessions.
// Observe the browser's transition without intercepting saves or unload prompts.
export function NavigationLoading() {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const navigation = (window as Window & { navigation?: EventTarget })
      .navigation;
    if (!navigation) return;
    const clear = () => setPending(false);
    const start = (event: Event) => {
      const { destination, downloadRequest, signal } = event as Event & {
        destination: { url: string; sameDocument: boolean };
        downloadRequest: string | null;
        signal: AbortSignal;
      };
      const target = new URL(destination.url);
      if (
        destination.sameDocument ||
        downloadRequest !== null ||
        target.origin !== location.origin ||
        target.pathname !== "/" ||
        signal.aborted
      )
        return;
      signal.addEventListener("abort", clear, { once: true });
      setPending(true);
    };
    navigation.addEventListener("navigate", start);
    navigation.addEventListener("navigateerror", clear);
    window.addEventListener("pageshow", clear);
    return () => {
      navigation.removeEventListener("navigate", start);
      navigation.removeEventListener("navigateerror", clear);
      window.removeEventListener("pageshow", clear);
    };
  }, []);
  return pending ? (
    <div className={styles.curtain}>
      <LoadingScreen />
    </div>
  ) : null;
}
