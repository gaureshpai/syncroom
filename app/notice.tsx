import Link from "next/link";
import type { ReactNode } from "react";
/** Public information must render without session cookies or a working database. */
export default function Notice({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main
      style={{
        maxWidth: 720,
        margin: "4vh auto",
        padding: "2rem",
        background: "white",
        lineHeight: 1.65,
      }}
    >
      <nav aria-label="Syncroom">
        <Link href="/">Open Syncroom</Link> · <Link href="/about">About</Link> ·{" "}
        <Link href="/privacy">Privacy</Link> · <Link href="/terms">Terms</Link>
      </nav>
      <h1>{title}</h1>
      {children}
    </main>
  );
}
