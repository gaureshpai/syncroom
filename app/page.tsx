import { editorAvailable } from "../lib/cutover";
import { RoomApp } from "../features/rooms/room-app";

import { headers } from "next/headers";
import { AliasRecovery } from "../components/AliasRecovery";
import { connection } from "next/server";
import Editor, { OutageSignOut } from "../components/EditorHome";
import { noticesAvailable } from "../lib/operator";
import { siteMode } from "../lib/site-mode";

export default async function Home() {
  await connection();
  const mode = siteMode();
  if (
    mode === "editor" &&
    process.env.VERCEL_ENV === "production" &&
    process.env.SYNCROOM_BACKEND === "supabase" &&
    process.env.SYNCROOM_SITE_URL
  ) {
    const site = new URL(process.env.SYNCROOM_SITE_URL);
    if (
      site.protocol === "https:" &&
      (await headers()).get("host")?.toLowerCase() !== site.host
    )
      return <AliasRecovery site={site.origin} />;
  }
  if (mode === "blocked" || (mode === "editor" && !(await editorAvailable())))
    return (
      <main role="alert">
        Syncroom is unavailable. Keep any unsaved document tabs open.
        {mode === "editor" && <OutageSignOut />}
      </main>
    );
  if (mode === "editor") return <Editor showNotices={noticesAvailable()} />;
  return <RoomApp />;
}
