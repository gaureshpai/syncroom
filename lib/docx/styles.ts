import { all, attr, child, on } from "./xml";

/** Character formatting the editor can show. Undefined means not set. */
export type Run = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  caps?: boolean;
  hidden?: boolean;
  highlight?: boolean;
  color?: string;
  font?: string;
  /** Points. */
  size?: number;
};
export type Block = {
  align?: string;
  /** Points of space before and after, and the left indent. */
  before?: number;
  after?: number;
  indent?: number;
  /** Skip the space between two paragraphs of the same style. */
  contextual?: boolean;
  outline?: number;
  numId?: string;
  level?: number;
};
export type Style = { run: Run; block: Block; name: string };

const hex = /^[\da-f]{6}$/i;
// Names end up inside a style attribute, so allow nothing that could end it.
const safeFont = /^[a-z][a-z\d -]{0,59}$/i;
// For files that name a font without describing it.
const serif = /times|cambria|georgia|garamond|palatino|book|roman/i;
const twips = (value: string | null) => {
  const n = Number(value);
  return value && Number.isFinite(n) ? n / 20 : undefined;
};

function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[])
    if (value[key] === undefined) delete value[key];
  return value;
}

export type Styles = ReturnType<typeof readStyles>;

export function readStyles(
  styles: Document | null,
  theme: Document | null,
  fonts: Document | null,
) {
  const themed = new Map<string, string>();
  for (const kind of ["major", "minor"]) {
    const latin = theme && all(theme, kind + "Font")[0];
    const name = latin && child(latin, "latin")?.getAttribute("typeface");
    if (name) themed.set(kind, name);
  }
  // A viewer without the font should still get something of the same kind.
  const generic = new Map<string, string>();
  for (const font of fonts ? all(fonts, "font") : []) {
    const family = attr(child(font, "family"), "val");
    generic.set(
      attr(font, "name") ?? "",
      family === "roman"
        ? "serif"
        : family === "modern"
          ? "monospace"
          : "sans-serif",
    );
  }
  function fontOf(props: Element) {
    const el = child(props, "rFonts");
    const theme = attr(el, "asciiTheme") ?? attr(el, "hAnsiTheme");
    const name =
      (theme && themed.get(theme.startsWith("major") ? "major" : "minor")) ||
      attr(el, "ascii") ||
      attr(el, "hAnsi");
    if (!name || !safeFont.test(name)) return;
    return (
      name +
      ", " +
      (generic.get(name) ?? (serif.test(name) ? "serif" : "sans-serif"))
    );
  }
  function run(props: Element | undefined): Run {
    if (!props) return {};
    const color = attr(child(props, "color"), "val");
    const size = Number(attr(child(props, "sz"), "val"));
    const underline = attr(child(props, "u"), "val");
    const mark = attr(child(props, "highlight"), "val");
    return compact({
      bold: on(child(props, "b")),
      italic: on(child(props, "i")),
      underline: underline === null ? undefined : underline !== "none",
      strike: on(child(props, "strike")) ?? on(child(props, "dstrike")),
      caps: on(child(props, "caps")),
      hidden: on(child(props, "vanish")),
      highlight: mark === null ? undefined : mark !== "none",
      color:
        color === null
          ? undefined
          : hex.test(color) && color !== "000000"
            ? "#" + color.toLowerCase()
            : "",
      font: fontOf(props),
      size: size > 0 && size <= 800 ? size / 2 : undefined,
    });
  }
  function block(props: Element | undefined): Block {
    if (!props) return {};
    const jc = attr(child(props, "jc"), "val");
    const spacing = child(props, "spacing");
    const ind = child(props, "ind");
    const num = child(props, "numPr");
    const outline = attr(child(props, "outlineLvl"), "val");
    return compact({
      align: jc
        ? ({ center: "center", right: "right", end: "right", both: "justify" }[
            jc
          ] ?? "left")
        : undefined,
      before: twips(attr(spacing, "before")),
      after: twips(attr(spacing, "after")),
      indent: twips(attr(ind, "left") ?? attr(ind, "start")),
      contextual: on(child(props, "contextualSpacing")),
      outline: outline === null ? undefined : Number(outline),
      numId: attr(num && child(num, "numId"), "val") ?? undefined,
      level: num
        ? Number(attr(child(num, "ilvl"), "val") ?? 0) || 0
        : undefined,
    });
  }

  const source = new Map<string, Element>();
  const defaults: Record<string, string> = {};
  for (const el of styles ? all(styles, "style") : []) {
    const id = attr(el, "styleId");
    if (!id) continue;
    source.set(id, el);
    if (attr(el, "default") === "1") defaults[attr(el, "type") ?? ""] = id;
  }
  const base = styles && all(styles, "docDefaults")[0];
  const pick = (outer: string, inner: string) => {
    const el = base && child(base, outer);
    return el ? child(el, inner) : undefined;
  };
  const root: Style = {
    run: run(pick("rPrDefault", "rPr")),
    block: block(pick("pPrDefault", "pPr")),
    name: "",
  };
  const known = new Map<string, Style>();
  function style(id: string | null | undefined, depth = 0): Style {
    const el = id ? source.get(id) : undefined;
    if (!id || !el || depth > 20) return { run: {}, block: {}, name: "" };
    const cached = known.get(id);
    if (cached) return cached;
    const parent = style(attr(child(el, "basedOn"), "val"), depth + 1);
    const result = {
      run: { ...parent.run, ...run(child(el, "rPr")) },
      block: { ...parent.block, ...block(child(el, "pPr")) },
      name: (attr(child(el, "name"), "val") ?? "").toLowerCase(),
    };
    known.set(id, result);
    return result;
  }
  return { root, defaults, style, run, block };
}
