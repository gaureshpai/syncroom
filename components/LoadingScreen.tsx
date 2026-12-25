import styles from "./LoadingScreen.module.css";

/** Use the same status at route, document and panel boundaries without delaying content. */
export function LoadingScreen({
  label = "Opening Syncroom…",
  size = "page",
}: {
  label?: string;
  size?: "page" | "panel" | "inline";
}) {
  return (
    <div
      className={`${styles.loader} ${styles[size]}`}
      role={size === "page" ? "status" : undefined}
      aria-live="polite"
      aria-atomic="true"
    >
      <svg
        className={styles.art}
        viewBox="0 0 160 136"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="80" cy="68" r="60" fill="#e9f1ff" />
        <path
          d="M56 26h44l18 18v64a7 7 0 0 1-7 7H56a7 7 0 0 1-7-7V33a7 7 0 0 1 7-7"
          fill="#c8dcff"
          transform="rotate(10 80 68)"
        />
        <path
          d="M52 19h43l21 21v65a8 8 0 0 1-8 8H52a8 8 0 0 1-8-8V27a8 8 0 0 1 8-8"
          fill="#2165da"
        />
        <path d="M95 19v16a5 5 0 0 0 5 5h16" fill="#a8ceff" />
        <g stroke="white" strokeWidth="5" strokeLinecap="round">
          <path d="M60 53h26" />
          <path d="M60 68h40" pathLength="1" className={styles.line} />
          <path d="M60 83h30" pathLength="1" className={styles.line} />
        </g>
        <g stroke="white" strokeWidth="2.6" strokeLinejoin="round">
          <path
            className={styles.mint}
            d="M35 49 12 58l10 4 4 10Z"
            fill="#008573"
          />
          <path
            className={styles.coral}
            d="M106 81l23 9-10 4-4 10Z"
            fill="#ed7036"
          />
        </g>
      </svg>
      {size === "page" && <strong>Syncroom</strong>}
      <span>{label}</span>
    </div>
  );
}
