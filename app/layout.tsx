import { NavigationLoading } from "../components/NavigationLoading";
import { configuredSiteUrl } from "../lib/site-url";
import type { Metadata } from "next";
import { connection } from "next/server";
import { siteMode } from "../lib/site-mode";
import "./globals.css";
import "./editor.css";

const metadataOrigin = configuredSiteUrl();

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
  metadataBase: metadataOrigin ? new URL(metadataOrigin) : undefined,
  openGraph: {
    title: "Syncroom | Collaborative documents",
    description:
      "A free open source learning room for Yjs and CRDT collaboration.",
    siteName: "Syncroom",
    type: "website",
    url: metadataOrigin,
  },
  twitter: {
    card: "summary",
    title: "Syncroom | Collaborative documents",
    description:
      "A free open source learning room for Yjs and CRDT collaboration.",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await connection();
  return (
    <html lang="en" data-site={siteMode()}>
      <body>
        {children}
        <NavigationLoading />
      </body>
    </html>
  );
}
