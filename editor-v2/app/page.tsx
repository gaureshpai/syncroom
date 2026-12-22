"use client";
import dynamic from "next/dynamic";

// The account and room state depend on this browser's session.
// Keep the Yjs client runtime out of the server renderer.
const Syncroom = dynamic(() => import("../components/Syncroom"), {
  ssr: false,
  loading: () => <div className="sr-empty">Opening Syncroom…</div>,
});
export default function Home() {
  return <Syncroom />;
}
