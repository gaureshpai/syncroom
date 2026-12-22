"use client";
import dynamic from "next/dynamic";

const Syncroom = dynamic(() => import("./Syncroom"), {
  ssr: false,
  loading: () => <div className="sr-empty">Opening Syncroom…</div>,
});
export default function EditorHome({
  showDrafts = true,
}: {
  showDrafts?: boolean;
}) {
  return <Syncroom showDrafts={showDrafts} />;
}
