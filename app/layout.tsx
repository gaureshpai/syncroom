import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Syncroom | Collaborative documents",
  description:
    "Learn collaborative editing with a free open source Yjs CRDT document room, Supabase Auth, and WebSockets.",
  applicationName: "Syncroom",
  authors: [{ name: "Gauresh Pai", url: "https://github.com/gaureshpai" }],
  creator: "Gauresh Pai",
  keywords: [
    "Yjs",
    "CRDT",
    "collaborative editor",
    "Supabase",
    "WebSocket",
    "open source",
  ],
  metadataBase: new URL("https://syncroom-omega.vercel.app"),
  openGraph: {
    title: "Syncroom | Collaborative documents",
    description:
      "A free open source learning room for Yjs and CRDT collaboration.",
    siteName: "Syncroom",
    type: "website",
    url: "https://syncroom-omega.vercel.app",
  },
  twitter: {
    card: "summary",
    title: "Syncroom | Collaborative documents",
    description:
      "A free open source learning room for Yjs and CRDT collaboration.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
