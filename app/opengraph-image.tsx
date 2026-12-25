import { ImageResponse } from "next/og";

export const alt = "Syncroom. Write documents together.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: 96,
        background: "#e8f5ee",
        color: "#17352a",
      }}
    >
      {/* The same mark as icon.svg. */}
      <svg width="72" height="120" viewBox="16 12 24 40">
        <path
          d="M20 32c0-9 7-16 16-16v16H20Zm0 0c0 9 7 16 16 16V32H20Z"
          fill="#128c55"
        />
      </svg>
      <div style={{ fontSize: 104, marginTop: 24 }}>Syncroom</div>
      <div style={{ fontSize: 44, marginTop: 12 }}>
        Write documents together.
      </div>
    </div>,
    size,
  );
}
