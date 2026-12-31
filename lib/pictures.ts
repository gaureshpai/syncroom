/** Pictures shown inside a document. They live with the room's files, and the
 * document holds only this name, so an edit can never point elsewhere. */
export const pictureKey =
  /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}-document-picture\.(png|jpg|gif|webp)$/;
export const pictureLimit = 4_000_000;

const types: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
/** The type to serve. Never one a browser would run, whatever the bytes are. */
export const pictureType = (key: string) =>
  pictureKey.test(key) ? types[key.split(".")[1]] : undefined;

export const pictureUrl = (roomId: string, key: string) =>
  "/api/files?" + new URLSearchParams({ roomId, picture: key });
