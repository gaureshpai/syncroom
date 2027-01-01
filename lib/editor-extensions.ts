import { Extension, mergeAttributes, Node } from "@tiptap/core";
import Highlight from "@tiptap/extension-highlight";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import {
  Color,
  FontFamily,
  FontSize,
  TextStyle,
} from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import { pictureKey, pictureUrl } from "./pictures";

const within = (value: unknown, max: number) =>
  typeof value === "number" && value > 0 && value <= max ? value : null;

/** A picture from this room's files. Any other address is ignored. */
const Picture = Node.create<{ roomId: string }>({
  name: "image",
  group: "inline",
  inline: true,
  draggable: true,
  addOptions: () => ({ roomId: "" }),
  addAttributes: () => ({
    file: { default: null },
    alt: { default: null },
    width: { default: null },
    height: { default: null },
  }),
  parseHTML() {
    return [
      {
        tag: "img[data-file]",
        // The file exists only in its own room.
        getAttrs: (el) =>
          el.dataset.room === this.options.roomId &&
          pictureKey.test(el.dataset.file ?? "") && {
            file: el.dataset.file,
            alt: el.getAttribute("alt"),
            width: within(Number(el.getAttribute("width")), 5000),
            height: within(Number(el.getAttribute("height")), 20000),
          },
      },
    ];
  },
  renderHTML({ node }) {
    const { file, alt, width, height } = node.attrs;
    const { roomId } = this.options;
    const known = typeof file === "string" && pictureKey.test(file);
    return [
      "img",
      mergeAttributes(
        known
          ? {
              src: pictureUrl(roomId, file),
              "data-file": file,
              "data-room": roomId,
            }
          : {},
        {
          alt: typeof alt === "string" ? alt : "",
          width: within(width, 5000),
          height: within(height, 20000),
          loading: "lazy",
          decoding: "async",
        },
      ),
    ];
  },
});

const markers = new Map([
  ["a", "lower-alpha"],
  ["A", "upper-alpha"],
  ["i", "lower-roman"],
  ["I", "upper-roman"],
]);

/** Space below and left indent in points, as an uploaded document sets them. */
const Spacing = Extension.create({
  name: "spacing",
  addGlobalAttributes() {
    const points = (css: "marginBottom" | "marginLeft", max: number) => ({
      default: null,
      parseHTML: (el: HTMLElement) =>
        el.style[css].endsWith("pt")
          ? within(Number.parseFloat(el.style[css]), max)
          : null,
    });
    return [
      {
        types: ["paragraph"],
        attributes: {
          space: {
            ...points("marginBottom", 200),
            renderHTML: ({ space }) =>
              within(space, 200) ? { style: `margin-bottom:${space}pt` } : {},
          },
          indent: {
            ...points("marginLeft", 400),
            renderHTML: ({ indent }) =>
              within(indent, 400) ? { style: `margin-left:${indent}pt` } : {},
          },
        },
      },
      {
        // The list keeps its own type. CSS cannot tell "a" from "A" in every
        // browser, so name the marker too.
        types: ["orderedList"],
        attributes: {
          type: {
            default: null,
            renderHTML: ({ type }) =>
              markers.has(type)
                ? { style: `list-style-type:${markers.get(type)}` }
                : {},
          },
        },
      },
      {
        types: ["tableCell", "tableHeader"],
        attributes: {
          background: {
            default: null,
            parseHTML: (el: HTMLElement) => el.dataset.background ?? null,
            renderHTML: ({ background }) =>
              /^#[\da-f]{6}$/i.test(background ?? "")
                ? {
                    "data-background": background,
                    style: `background-color:${background}`,
                  }
                : {},
          },
        },
      },
    ];
  },
});

/** Everything that decides what a document can contain.
 * An editor deletes content it does not know, for everyone in the room. When
 * you add or change a node, mark or attribute here, raise editorVersion too. */
export const contentExtensions = [
  StarterKit.configure({
    undoRedo: false,
    link: { openOnClick: false, defaultProtocol: "https" },
  }),
  TextStyle,
  FontFamily,
  FontSize,
  Color,
  Highlight,
  TextAlign.configure({ types: ["paragraph", "heading"] }),
  TableKit.configure({ table: { renderWrapper: true } }),
  Picture,
  Spacing,
];

/** The same content, able to load the pictures of one room. */
export const contentFor = (roomId: string) =>
  contentExtensions.map((extension) =>
    extension === Picture ? Picture.configure({ roomId }) : extension,
  );
