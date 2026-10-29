import {
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { findDocumentMatches, nextDocumentMatch } from "./find-matches";

// Measure wrapped text without focusing the editor or changing the query caret.
function revealMatch(editor: HTMLTextAreaElement, start: number, end: number) {
  editor.setSelectionRange(start, end);
  const style = getComputedStyle(editor);
  const mirror = document.createElement("div");
  for (const property of [
    "font",
    "letter-spacing",
    "line-height",
    "text-indent",
    "tab-size",
    "padding",
    "text-wrap",
    "word-break",
    "word-spacing",
    "direction",
    "text-transform",
  ]) {
    mirror.style.setProperty(property, style.getPropertyValue(property));
  }
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    width: `${editor.clientWidth}px`,
    boxSizing: "border-box",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    left: "0",
    top: "0",
  });
  mirror.textContent = editor.value.slice(0, start);
  const marker = document.createElement("span");
  marker.textContent = editor.value.slice(start, end) || "\u200b";
  mirror.append(marker, document.createTextNode(editor.value.slice(end)));
  document.body.append(mirror);
  try {
    const first = marker.getClientRects()[0];
    if (!first) return;
    const top = first.top - mirror.getBoundingClientRect().top;
    const bottom = top + first.height;
    if (
      top < editor.scrollTop ||
      bottom > editor.scrollTop + editor.clientHeight
    )
      editor.scrollTop = Math.max(0, top - editor.clientHeight / 2);
  } finally {
    mirror.remove();
  }
}

export function DocumentSearch({
  content,
  editorRef,
  disabled = false,
}: {
  content: string;
  editorRef: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const result = useMemo(
    () =>
      findDocumentMatches(content, open && !disabled ? query : "", matchCase),
    [content, query, matchCase, open, disabled],
  );
  const count = result.matches.length;
  const index = Math.min(active, Math.max(0, count - 1));
  const selected = result.matches[index];
  let previewStart = Math.max(0, (selected?.start ?? 0) - 40);
  let previewEnd = Math.min(content.length, (selected?.end ?? 0) + 40);
  // Context boundaries must not split a Unicode surrogate pair.
  if (previewStart > 0 && /[\uDC00-\uDFFF]/.test(content[previewStart] ?? ""))
    previewStart--;
  if (/[\uD800-\uDBFF]/.test(content[previewEnd - 1] ?? "")) previewEnd++;

  function selectMatch(position: number) {
    const match = result.matches[position];
    if (match && editorRef.current)
      revealMatch(editorRef.current, match.start, match.end);
  }
  function navigate(direction: 1 | -1) {
    const next = nextDocumentMatch(index, count, direction);
    setActive(next);
    selectMatch(next);
    // Enter must continue searching, never insert a newline in the document.
    input.current?.focus({ preventScroll: true });
  }
  function close() {
    setOpen(false);
    editorRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (open && !disabled) {
      input.current?.focus();
      input.current?.select();
    }
  }, [open, disabled]);

  useEffect(() => {
    // A peer update can change match offsets. Refresh the selection only while
    // the search controls own focus; never move a collaborator's typing caret.
    if (open && root.current?.contains(document.activeElement)) {
      const match = result.matches[index];
      if (match && editorRef.current)
        revealMatch(editorRef.current, match.start, match.end);
    }
  }, [result, index, open, editorRef]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (disabled || event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      const inSearch = target instanceof Node && root.current?.contains(target);
      if (target !== editorRef.current && !inSearch) return;
      if (
        event.key.toLowerCase() === "f" &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        setOpen(true);
        input.current?.focus();
        input.current?.select();
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        setOpen(false);
        editorRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, editorRef, open]);

  return (
    <div className="document-search" ref={root}>
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open && !disabled}
        aria-controls={panelId}
        onClick={() => {
          setOpen(true);
          input.current?.focus();
          input.current?.select();
        }}
      >
        Find in document
      </button>
      {open && !disabled && (
        <search
          className="document-search-panel"
          id={panelId}
          aria-label="Find in document"
        >
          <label>
            Find text
            <input
              ref={input}
              type="search"
              value={query}
              maxLength={256}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  navigate(event.shiftKey ? -1 : 1);
                }
              }}
            />
          </label>
          <label className="document-search-case">
            <input
              type="checkbox"
              checked={matchCase}
              onChange={(event) => {
                setMatchCase(event.target.checked);
                setActive(0);
              }}
            />
            Match case
          </label>
          <span role="status" aria-live="polite">
            {!query
              ? "Enter text to find"
              : count
                ? `${index + 1} of ${count}${result.truncated ? "+" : ""} matches`
                : "No matches"}
          </span>
          <button type="button" disabled={!count} onClick={() => navigate(-1)}>
            Previous match
          </button>
          <button type="button" disabled={!count} onClick={() => navigate(1)}>
            Next match
          </button>
          <button type="button" onClick={close}>
            Close find
          </button>
          {selected && (
            <p className="document-search-preview">
              {previewStart > 0 ? "…" : ""}
              {content.slice(previewStart, selected.start)}
              <mark>{content.slice(selected.start, selected.end)}</mark>
              {content.slice(selected.end, previewEnd)}
              {previewEnd < content.length ? "…" : ""}
            </p>
          )}
          {result.truncated && (
            <p className="document-search-limit">
              Only the first 10,000 matches are shown. Narrow your search.
            </p>
          )}
        </search>
      )}
    </div>
  );
}
