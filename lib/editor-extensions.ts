import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import {
  Color,
  FontFamily,
  FontSize,
  TextStyle,
} from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";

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
];
