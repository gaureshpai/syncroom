import * as Y from "yjs";
import { pictureKey } from "../pictures";
import { bucket, ServiceError, service } from "./backend";

/** Every picture a document shows, wherever it is nested. */
export function picturesIn(state: Uint8Array) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const keys = new Set<string>();
    for (const node of doc
      .getXmlFragment("content")
      .createTreeWalker(
        (node) => node instanceof Y.XmlElement && node.nodeName === "image",
      )) {
      const key = (node as Y.XmlElement).getAttribute("file");
      if (key && pictureKey.test(key)) keys.add(key);
    }
    return [...keys];
  } finally {
    doc.destroy();
  }
}

/** Safe to repeat after a lost reply. A copy that exists already is kept. */
export async function copyPictures(
  state: Uint8Array,
  from: string,
  to: string,
) {
  const keys = picturesIn(state);
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let key = keys.pop(); key; key = keys.pop()) {
        try {
          await service("/storage/v1/object/copy", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              bucketId: bucket,
              sourceKey: from + "/" + key,
              destinationKey: to + "/" + key,
            }),
          });
        } catch (error) {
          // Storage answers 400, 404 or 409 when the copy exists already or the
          // original is gone. Anything else can be tried again.
          if (
            !(
              error instanceof ServiceError &&
              [400, 404, 409].includes(error.status)
            )
          )
            throw error;
        }
      }
    }),
  );
}
