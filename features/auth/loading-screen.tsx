export function LoadingScreen({ label }: { label: string }) {
  return (
    <main className="auth-screen">
      <div className="auth-card loading-card">
        <span className="brand-mark">◒</span>
        <p>{label}</p>
      </div>
    </main>
  );
}
