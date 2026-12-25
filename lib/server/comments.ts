import * as Y from "yjs";

export type Author = { id: string; name: string; owner: boolean };
type Note = {
  name: string;
  quote: string;
  body: string;
  time: number;
  /** Missing on comments saved before authors were recorded. */
  userId?: string;
};

type Place = { client: number; clock: number };
type Saved = Map<string, { note: Note; place: Place }>;

const notes = (doc: Y.Doc) => doc.getMap<Note>("comments");
/** The operation that last set this key. */
const placeOf = (doc: Y.Doc, id: string) =>
  notes(doc)._map.get(id)?.lastId as Place;

export function savedComments(doc: Y.Doc): Saved {
  return new Map(
    [...notes(doc).entries()].map(([id, note]) => [
      id,
      { note, place: placeOf(doc, id) },
    ]),
  );
}

/** The note as its real author would have written it, or null if malformed. */
function signed(note: Note | undefined, author: Author | null): Note | null {
  if (
    typeof note?.name !== "string" ||
    typeof note.quote !== "string" ||
    typeof note.body !== "string" ||
    !Number.isFinite(note.time)
  )
    return null;
  const { quote, body, time } = note;
  return author
    ? { name: author.name, quote, body, time, userId: author.id }
    : { name: "Unknown author", quote, body, time };
}

function same(a: unknown, b: unknown) {
  if (typeof a !== "object" || typeof b !== "object" || !a || !b)
    return Object.is(a, b);
  const [left, right] = [a, b] as Record<string, unknown>[];
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.is(left[key], right[key]))
  );
}

/** Undo what an update may not do to comments: speak as someone else, rewrite
 * a saved comment, or remove another person's. The rest of the update stands,
 * so one bad comment can never block or lose someone's queued edits.
 *
 * Yjs stores operations that arrive before the ones they depend on, and applies
 * them during a later request, which can be somebody else's. So a change counts
 * as the sender's only if the bytes they sent contain it.
 * Returns whether anything was corrected. */
export function correctComments(
  doc: Y.Doc,
  before: Saved,
  incoming: Uint8Array,
  author: Author,
) {
  const { structs, ds } = Y.decodeUpdate(incoming);
  const wrote = ({ client, clock }: Place, note: Note) =>
    structs.some(
      (item) =>
        item instanceof Y.Item &&
        item.id.client === client &&
        item.id.clock <= clock &&
        clock < item.id.clock + item.length &&
        item.content instanceof Y.ContentAny &&
        same(item.content.arr[clock - item.id.clock], note),
    );
  const removed = ({ client, clock }: Place) =>
    !!ds.clients
      .get(client)
      ?.some(
        (range) => range.clock <= clock && clock < range.clock + range.len,
      );
  const map = notes(doc);
  let corrected = false;
  doc.transact(() => {
    const set = (id: string, note: Note) => {
      map.set(id, note);
      corrected = true;
    };
    for (const [id, { note, place }] of before) {
      const allowed =
        author.owner || !note?.userId || note.userId === author.id;
      if (map.has(id) ? !same(note, map.get(id)) : !allowed || !removed(place))
        set(id, note);
    }
    for (const [id, note] of [...map.entries()]) {
      if (before.has(id)) continue;
      const mine = wrote(placeOf(doc, id), note);
      const own = signed(note, mine ? author : null);
      if (!own) {
        map.delete(id);
        corrected = true;
      } else if (!same(own, note)) set(id, own);
    }
  });
  return corrected;
}
