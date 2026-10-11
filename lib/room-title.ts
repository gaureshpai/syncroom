// Yjs metadata arrives from other clients and persisted binary updates. Its
// generic TypeScript type cannot validate the values actually received.
export function createRoomTitleReader(initialTitle: unknown) {
  const normalize = (value: unknown) => {
    if (typeof value !== "string") return;
    const title = value.trim();
    if (title.length < 2 || title.length > 80) return;
    return title;
  };
  let lastValid = normalize(initialTitle) ?? "Untitled room";
  return (value: unknown) => {
    const title = normalize(value);
    if (title !== undefined) lastValid = title;
    return lastValid;
  };
}
