import { type ReactNode, useEffect, useRef } from "react";

const focusableSelector =
  'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';
const openDialogs: HTMLElement[] = [];
let previousBodyOverflow: string | undefined;

function focusableElements(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>(focusableSelector)]
    .filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.matches(":disabled") &&
        element.getAttribute("aria-disabled") !== "true" &&
        !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === "visible",
    )
    .sort((left, right) => {
      // Positive tabindex values precede normal DOM-order tab stops.
      const leftOrder = left.tabIndex || Number.MAX_SAFE_INTEGER;
      const rightOrder = right.tabIndex || Number.MAX_SAFE_INTEGER;
      return leftOrder - rightOrder;
    });
}

export function Dialog({
  children,
  labelledBy,
  onClose,
  className = "modal-backdrop",
}: {
  children: ReactNode;
  labelledBy: string;
  onClose: () => void;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const opener = document.activeElement;
    const isTopDialog = () => openDialogs[openDialogs.length - 1] === container;
    const firstFocusable = () => focusableElements(container)[0] ?? container;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopDialog() || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey)
        return;
      const elements = focusableElements(container);
      const current = elements.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      if (!elements.length) {
        container.focus();
        return;
      }
      const next = event.shiftKey
        ? current <= 0
          ? elements.length - 1
          : current - 1
        : current < 0 || current === elements.length - 1
          ? 0
          : current + 1;
      elements[next].focus();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (
        isTopDialog() &&
        event.target instanceof Node &&
        !container.contains(event.target)
      )
        firstFocusable().focus();
    };

    if (!openDialogs.length)
      previousBodyOverflow = document.body.style.overflow;
    openDialogs.push(container);
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    firstFocusable().focus();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      const wasTopDialog = isTopDialog();
      const index = openDialogs.indexOf(container);
      if (index >= 0) openDialogs.splice(index, 1);
      const remainingDialog = openDialogs[openDialogs.length - 1];
      if (!remainingDialog) {
        document.body.style.overflow = previousBodyOverflow ?? "";
        previousBodyOverflow = undefined;
      }
      if (wasTopDialog) {
        if (
          opener instanceof HTMLElement &&
          opener.isConnected &&
          (!remainingDialog || remainingDialog.contains(opener))
        )
          opener.focus({ preventScroll: true });
        else if (remainingDialog)
          (focusableElements(remainingDialog)[0] ?? remainingDialog).focus();
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={className}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      tabIndex={-1}
    >
      {children}
    </div>
  );
}
