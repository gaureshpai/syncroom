import { notFound } from "next/navigation";
import { connection } from "next/server";
import { contactLink, noticesAvailable, operator } from "../../lib/operator";
import { siteMode } from "../../lib/site-mode";
import Notice from "../notice";
export const metadata = {
  robots: { index: false, follow: false },
  title: "Syncroom usage terms",
};
export default async function Terms() {
  await connection();
  if (siteMode() !== "editor" || !noticesAvailable()) notFound();
  const host = operator();
  return (
    <Notice title="Using Syncroom">
      <p>
        {host ? (
          <>
            These terms cover this site, which {host.name} runs. Questions go to{" "}
            <a href={contactLink(host)}>{host.contact}</a>.
          </>
        ) : (
          "These draft terms describe the review build."
        )}{" "}
        Use it only with permission from its operator and with material you have
        permission to share.
      </p>
      <h2>Shared rooms</h2>
      <p>
        Protect your account and invitation links. Invite only intended
        recipients. Other editors can change content and a room owner can revoke
        access or delete the room. Do not bypass permissions, disrupt service or
        upload harmful files.
      </p>
      <h2>Keeping a copy</h2>
      <p>
        Keep independent copies of important work. Offline changes can be lost
        if you clear browser data or lose your device. Exports do not include
        full history or attachments. Report access or recovery problems to your
        server operator.
      </p>
    </Notice>
  );
}
