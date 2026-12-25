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
        <h1>Page not found</h1>
        <p>Check the address, or go back to your documents.</p>
        <a href="/">Open Syncroom</a>
      </section>
    </main>
  );
}
