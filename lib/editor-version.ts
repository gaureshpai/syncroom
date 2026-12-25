/** The document format this build understands. See editor-extensions.ts. */
export const editorVersion = 1;

/** Tabs opened before versions were sent use the first format. A tab from a
 * newer build is refused too, since a rollback leaves it ahead of everyone. */
export function outdatedTab(sent: unknown, current = editorVersion) {
  return (sent ?? 1) !== current;
}
