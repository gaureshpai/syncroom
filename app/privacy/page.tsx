import { notFound } from "next/navigation";
import { connection } from "next/server";
import { contactLink, noticesAvailable, operator } from "../../lib/operator";
import { siteMode } from "../../lib/site-mode";
import Notice from "../notice";
export const metadata = {
  robots: { index: false, follow: false },
  title: "Syncroom privacy",
};
export default async function Privacy() {
  await connection();
  if (siteMode() !== "editor" || !noticesAvailable()) notFound();
  const host = operator();
  return (
    <Notice title="Privacy in Syncroom">
      {host && (
        <>
          <h2>Who runs this site</h2>
          <p>
            {host.name} runs this site. Contact{" "}
            <a href={contactLink(host)}>{host.contact}</a> about your data.
          </p>
          <p>Hosting: {host.hosting}</p>
          <p>How long data is kept: {host.retention}</p>
          <p>How to have data deleted: {host.deletion}</p>
        </>
      )}
      <h2>Account information</h2>
      <p>
        Hosted sign-in uses Supabase Auth. If you choose Google, Google shares
        an account identifier, email and basic profile with Supabase. Syncroom
        uses your identity to authorize room access and match invitations. Other
        participants can see your display name and activity. Local servers use a
        separate account database.
      </p>
      <h2>Documents and devices</h2>
      <p>
        The server stores document updates, membership, comments and activity.
        Hosted attachments use private Supabase Storage. The browser uses
        session cookies and stores pending edits locally. Collaborators can see
        shared content and cursor presence. Server operators and hosting
        providers can process stored data. If live updates are on, Supabase
        Realtime tells open tabs that a document changed, without its text.
        Documents are not end-to-end encrypted.
      </p>
      <h2>Retention and control</h2>
      <p>
        History may contain text you later remove. Account and document records
        have no automatic expiry in this build. Removing access cannot recall
        downloaded copies. Sign-out does not erase pending edits. Export your
        work before clearing browser storage. Contact the operator who provided
        this server about account access, correction or deletion, including
        retained backups.
      </p>
      {!host && (
        <p>
          This notice describes the candidate. The operator must confirm contact
          details, hosting, retention and deletion procedures before public use.
        </p>
      )}
    </Notice>
  );
}
