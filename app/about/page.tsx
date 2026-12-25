import { notFound } from "next/navigation";
import { connection } from "next/server";
import { noticesAvailable } from "../../lib/operator";
import { siteMode } from "../../lib/site-mode";
import Notice from "../notice";
export const metadata = {
  robots: { index: false, follow: false },
  title: "About Syncroom",
};
export default async function About() {
  await connection();
  if (siteMode() !== "editor" || !noticesAvailable()) notFound();
  return (
    <Notice title="Write together in Syncroom">
      <p>
        Create a document, share a room with invited collaborators and see their
        changes as you write. Add comments, control who can edit and export a
        copy.
      </p>
      <h2>Why sign in?</h2>
      <p>
        Your account connects you to your rooms and permissions. On a hosted
        server, Google sign-in requests your account identifier, email and basic
        profile to identify you, show your name and match invitations. Syncroom
        does not ask for Google Drive or Gmail access.
      </p>
      <p>
        Working offline? Keep the same browser profile and reconnect before
        moving to another device. Check for Saved and confirm your changes from
        a second session.
      </p>
    </Notice>
  );
}
