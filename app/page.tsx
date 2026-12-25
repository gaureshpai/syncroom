import { editorAvailable } from "../lib/cutover";
import { RoomApp } from "../features/rooms/room-app";

import { connection } from "next/server";
import Editor, { OutageSignOut } from "../components/EditorHome";
import { noticesAvailable } from "../lib/operator";
import { siteMode } from "../lib/site-mode";

export default async function Home() {
  await connection();
  const mode = siteMode();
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
