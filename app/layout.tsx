import { NavigationLoading } from "../components/NavigationLoading";
import { configuredSiteUrl } from "../lib/site-url";
import type { Metadata } from "next";
import { connection } from "next/server";
import { siteMode } from "../lib/site-mode";
import "./globals.css";
import "./editor.css";

const metadataOrigin = configuredSiteUrl();
const title = "Syncroom | Collaborative documents";
const description =
  "Write documents together in your browser. Invite people, comment and keep named versions. Free and open source.";

export const metadata: Metadata = {
  title,
  description,
  applicationName: "Syncroom",
  authors: [{ name: "Gauresh Pai", url: "https://github.com/gaureshpai" }],
  creator: "Gauresh Pai",
  keywords: [
    "collaborative editor",
    "shared documents",
    "word processor",
    "Yjs",
    "open source",
  ],
  metadataBase: metadataOrigin ? new URL(metadataOrigin) : undefined,
  openGraph: {
    title,
    description,
    siteName: "Syncroom",
    type: "website",
    url: metadataOrigin,
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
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
