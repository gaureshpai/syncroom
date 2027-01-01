import { all, attr, child } from "./xml";

type Level = {
  format: string;
  start: number;
  text: string;
  /** The number of outer levels that restart it. Without it, all of them. */
  restart?: number;
};
type List = { counts: (number | undefined)[]; levels: Level[] };

const roman: [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];
function write(n: number, format: string) {
  if (/roman$/i.test(format) && n > 0 && n < 4000) {
    let text = "";
    for (const [value, letters] of roman)
      while (n >= value) {
        text += letters;
        n -= value;
      }
    return format.startsWith("upper") ? text.toUpperCase() : text;
  }
  if (/letter$/i.test(format) && n > 0) {
    const text = String.fromCharCode(97 + ((n - 1) % 26)).repeat(
      Math.min(10, Math.ceil(n / 26)),
    );
    return format.startsWith("upper") ? text.toUpperCase() : text;
  }
  return format === "decimalZero" && n < 10 ? "0" + n : String(n);
}

/**
 * Word stores list membership, not the numbers. Count them as it would: lists
 * with the same definition share one count, unless one says where to restart.
 */
export function readNumbering(source: Document | null) {
  const abstract = new Map<string, List>();
  const instances = new Map<
    string,
    { list: List; restart: Map<number, number>; used: Set<number> }
  >();
  for (const el of source ? all(source, "abstractNum") : []) {
    const levels: Level[] = [];
    for (const lvl of all(el, "lvl"))
      levels[Number(attr(lvl, "ilvl")) || 0] = {
        format: attr(child(lvl, "numFmt"), "val") ?? "decimal",
        start: Number(attr(child(lvl, "start"), "val") ?? 1) || 0,
        text: attr(child(lvl, "lvlText"), "val") ?? "",
        restart: child(lvl, "lvlRestart")
          ? Number(attr(child(lvl, "lvlRestart"), "val")) || 0
          : undefined,
      };
    abstract.set(attr(el, "abstractNumId") ?? "", { counts: [], levels });
  }
  for (const el of source ? all(source, "num") : []) {
    const list = abstract.get(attr(child(el, "abstractNumId"), "val") ?? "");
    if (!list) continue;
    const restart = new Map<number, number>();
    for (const change of all(el, "lvlOverride")) {
      const start = attr(child(change, "startOverride"), "val");
      if (start !== null)
        restart.set(Number(attr(change, "ilvl")) || 0, Number(start) || 0);
    }
    instances.set(attr(el, "numId") ?? "", { list, restart, used: new Set() });
  }
  /** Move to the next item and describe it, or nothing if it has no number. */
  return (numId: string | undefined, at = 0) => {
    const instance = numId ? instances.get(numId) : undefined;
    const level = instance?.list.levels[at];
    if (!instance || !level) return;
    const { counts, levels } = instance.list;
    const restart =
      instance.used.has(at) && counts[at] !== undefined
        ? undefined
        : instance.restart.get(at);
    instance.used.add(at);
    const value = restart ?? (counts[at] ?? level.start - 1) + 1;
    counts[at] = value;
    for (let i = at + 1; i < counts.length; i++)
      if (at < (levels[i]?.restart ?? i)) counts[i] = undefined;
    if (level.format === "none") return;
    return {
      bullet: level.format === "bullet",
      format: level.format,
      value,
      // Lists here show one number. "1.1" or "Article 1" has to be text.
      simple: new RegExp(`^[^%\\p{L}\\d]*%${at + 1}[^%\\p{L}\\d]*$`, "u").test(
        level.text,
      ),
      label: level.text.replace(/%([1-9])/g, (_, digit) => {
        const i = Number(digit) - 1;
        const other = levels[i];
        return other
          ? write(
              counts[i] ?? other.start,
              i === at ? level.format : other.format,
            )
          : "";
      }),
    };
  };
}
