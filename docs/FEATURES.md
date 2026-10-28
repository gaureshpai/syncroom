# Workspace improvements

## Download the current document

Use **Download text** to request a UTF-8 `.txt` copy of the current local text.
This includes pending edits and remains available for nonempty text after a
shared save fails. Downloading does not flush writes, change authentication,
record an edit, or claim that the document has been saved to Supabase. An empty
room can be downloaded after it is ready. While an empty room is still loading,
the action is disabled.

The filename uses the last valid room title, removes unsafe path/control
characters and reserved device names, and stays within a conservative UTF-8
byte limit. Exported content remains literal text, including Unicode and line
endings. Browser download failures are reported separately from editor errors.

Unit regressions cover exact bytes, Unicode, filename safety and independent
export snapshots. Browser regressions capture actual downloads during held and
failed saves and verify that exporting does not acknowledge or alter the shared
state. Current-head CI results are recorded on the feature PR; the presence of
a test is not evidence that it passed.


## Find text without changing the document

Use **Find in document**, or Ctrl/Cmd+F while the document or find controls have
focus. Literal search supports Unicode and a Match case option; punctuation is
never interpreted as a regular expression. Enter/Shift+Enter and next/previous
buttons wrap through results while keeping the query input focused. Escape
closes find and returns to the editor. The browser's normal Find shortcut is
preserved outside the editor/find controls.

Matches use source UTF-16 offsets so emoji and case-insensitive search do not
shift selections. Peer updates refresh match counts and positions. Recomputing
results never moves the caret while the user is typing in the editor. Search
accepts up to 256 query characters and reports when only the first 10,000
matches are available, allowing users to narrow a very broad query.
