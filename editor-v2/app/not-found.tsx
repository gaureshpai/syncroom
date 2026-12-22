export default function NotFound() {
  return (
    <main
      style={{
        display: "grid",
        minHeight: "100vh",
        placeItems: "center",
        fontFamily: "Geist, system-ui, sans-serif",
      }}
    >
      <section style={{ textAlign: "center" }}>
        <p style={{ color: "#3563e9", fontWeight: 700 }}>SYNCROOM</p>
        <h1>That room does not exist.</h1>
        <a href="/">Return to the workspace</a>
      </section>
    </main>
  );
}
