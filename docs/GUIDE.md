# Write and review together

The [40-second walkthrough](Syncroom-demo.webm) shows an earlier local editor build. Asha and Mira are synthetic accounts. The recording starts after sign-in. It uses two browser sessions, SQLite, and a simulated network outage. The captions and pointer highlight are part of the recording. It does not show a live Google login or the deployed site.

## Try the walkthrough

1. Start the [local editor](EDITOR.md#run-locally). Open its URL in two separate browser profiles. Create an account in each profile using unique test names and passwords. Two tabs in one profile share sign-in cookies.
2. In the first profile choose **New document**. Enter a title. Leave the room password empty for invitation-only access. Type a line and choose a heading in **Paragraph style**. Add a bulleted list and wait for **Saved**.
3. Select **Share**, choose **Editor**, then **Create invite link**. In hosted mode enter the second account's confirmed email. Copy the link into the second profile. Send it privately. When the operator enables hosted mail, the owner can also choose **Email this link** once. Provider acceptance does not confirm delivery. Keep the original link private. Standalone links are bearer links. Anyone holding one could use it first.
4. In the second profile add another list item. Confirm it appears in the first. Select text, add a comment and choose **Comment**. The second writer can respond. Resolve the comment once the review is complete.
5. With the document already open, take only the first browser offline using its developer tools. Add an item. Look for the offline status. The second browser will not see it until the first reconnects. Restore networking, wait for **Saved**, and reload both. Check the same three items appear.
6. In **Share**, the owner can change a member to **Viewer** or **Remove** access. A viewer can read and copy. Removing access blocks future server requests. It cannot recall an existing copy.

## What the status means

| Status | What to do |
| --- | --- |
| Saved | The server acknowledged this browser's changes. A second client may still be waiting for the next poll. |
| Saving or reconnecting | Leave the tab open. Check the connection and the other editor's status. |
| Offline · changes on this device | The browser queued changes for this account and room. Return using the same profile and origin. Do not clear site data. |
| Keep tab open | Browser storage could not retain everything. Copy the text now. |
| View only · Local edits pending | You see the current shared copy. Your unsent changes remain in this profile. Keep it intact and contact the owner. When edit access returns, verify that the changes appear once in a second session. |
| Not saved · local draft | Storage failed and the server rejected the changes. Sync has stopped. Keep this tab open, use Download, verify the file, then reconcile with an authorized editor. Reloading loses the memory-only copy. |
| Not saved | The host rejected the size. Preserve a local copy before closing. Reopen on a compatible host or recover the queued changes with the operator. |

### Named versions and recovery

Owners and editors can open **File → Version history**. Wait for **Saved**, enter a name and choose **Save version**. Each version captures the server's current title, formatted document and comments, including other people's synced edits. Offline edits still waiting to sync are excluded. Versions are manual and immutable, with a limit of 50 per document. Viewers cannot access history. Reopen the dialog to refresh the list.

Select a version for a read-only text preview. **Restore as private copy** creates a new document owned by you. Open the restored copy from the link or dashboard. The original and its connected editors stay unchanged. The copy starts with no other members, password, attachments or earlier versions. A retry from the same preview reuses the copy while it exists. Deleting it clears that retry record. Reopening the preview starts a new request, so check the dashboard after a lost response. Deleting the original removes its history but keeps existing copies.

SQLite creates the tables on startup. Hosted installations require the updated standalone-v2.sql schema and RPC before using history. A new version counts as activity for migration rollback checks.

### Upload a Word document

Choose **File → Upload Word document (.docx)** in any document, or **Upload .docx** on the documents page. The file becomes a new document that you own, named after the file. Share it like any other. The document you had open does not change.

Your browser reads the file. Only its text and pictures are sent. Keep the tab open until the new document appears. Closing the window cancels the upload and removes the unfinished document. If the tab closed or the connection dropped partway, check the documents page and delete anything unfinished.

| From Word | In Syncroom |
| --- | --- |
| Headings, bold, italic, underline, strikethrough, colors, fonts and sizes, alignment, left indents, space between paragraphs, web links | Kept. Highlights become yellow. Line spacing follows the editor. |
| Bulleted and numbered lists | Kept with their levels and numbers. Heading numbers, and numbers such as 1.1 or Article 1, become text. |
| Tables | Kept with merged cells, column widths, header rows and cell colors. Borders use one style. With the cursor in a table, the **Table** menu adds and deletes rows and columns. |
| Pictures | Kept in PNG, JPEG, GIF, WebP and BMP. Anything over 4 MB is made smaller. EMF, WMF, TIFF, charts, SmartArt and shapes are left out. |
| Footnotes and endnotes | Moved to the end and numbered in the text. |
| Text boxes and equations | Become plain paragraphs and plain text. |
| Tracked changes | Accepted. |
| Headers, footers, page numbers, page breaks, columns and Word comments | Left out. The editor is one flowing page. |

Syncroom lists what changed before it opens the document. A file can be up to 200 MB. The text, without pictures, can fill 8 MB of storage, which is roughly 1,200 dense pages. Older .doc files and files with a password have to be saved as .docx first.

### Editing and downloads

Use **Edit → Find and replace** or Ctrl/Cmd+F in the editor. Viewers can find only. Searches are literal within each text block and can match across formatting. Replace all supports up to 1,000 matches and 100,000 replacement characters (UTF-16 units). Plain text uses one newline between blocks, matching **Compare draft**. It omits formatting, pictures and comments. The HTML download carries its pictures inside the file.

Use **Download** for an HTML or plain text copy. Use **Print** to print or save as PDF. These exports omit membership, live history and attachments. In hosted mode **Details** lists room attachments. Uploads require edit access. Verify a download before relying on it.

## Bring over an unsaved legacy draft

1. On the old website keep the affected tab open. Use **Download text** in its toolbar before signing out, reloading or switching domains. Save the exact title separately. Keep a protected copy even if the site says it saved.
2. Once the operator has confirmed the room mapping, sign in with the same identity and open the mapped document. An old invitation cannot grant access here. Ask the owner for a new link if required.
3. Choose **Compare draft** and select the original UTF-8 text file up to 8 MB. The comparison stays in this browser and makes no automatic changes. Check blank lines, title and formatting. If the texts differ, copy only the intended edits, close the comparison and paste into a review copy with permission. Keep the originals until an authorized editor confirms the merged result from another session.

The dashboard flags pending document records for this account and backend in this browser. A missing document may require restored access. **Check local edits** means at least one record needs attention. Preserve the profile and ask the operator to recover it. No banner can rule out edits in other browsers, memory-only tabs or old origins.

## Sign-in and recovery

The standalone server never sends email. Hosted email confirmation and Google sign-in require configured providers and a canonical app URL. Use the same browser for the sign-in request and callback. If a link opens under a different account, sign out and reopen the original link with the intended account. A failed recipient match does not spend the invitation.

A room that disappears after a backend switch can still exist in the other store. Stop before creating a replacement or deleting browser storage. Check the server address and account with the operator. See [backup and restore](OPERATIONS.md) and [legacy recovery](MIGRATION.md#cutover-fence-and-recovery).

## Record another demonstration

With the production build, project Chromium and Playwright FFmpeg already installed, run `node scripts/demo.mjs Syncroom-preview.webm` from the repository root. Use a new filename. The runner creates temporary users, keeps credentials outside the recorded viewport, blocks external browser requests and verifies video playback. It never signs in to production.
