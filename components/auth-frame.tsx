import type { ReactNode } from "react";
export function FileIcon() {
  return (
    <svg width="32" height="38" viewBox="0 0 32 38" aria-hidden="true">
      <path
        d="M1 4Q1 0 5 0H20L31 11V34Q31 38 27 38H5Q1 38 1 34Z"
        fill="#2368df"
      />
      <path d="M20 0V9Q20 11 22 11H31" fill="#a6ceff" />
      <path stroke="white" strokeWidth="2" d="M8 17H24M8 22H24M8 27H19" />
    </svg>
  );
}

export function Brand() {
  return (
    <a className="sr-brand" href="/">
      <FileIcon />
      Syncroom
    </a>
  );
}

export function Avatar({ name, color }: { name: string; color?: string }) {
  return (
    <span className="sr-avatar" style={{ backgroundColor: color }} title={name}>
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main className="sr-auth">
      <section className="sr-auth-main">
        <Brand />
        {children}
      </section>
      <aside aria-hidden="true" className="sr-scene">
        <div className="sr-sheet">
          <div className="sr-row">
            <FileIcon /> <span>Field notes</span>
            <Avatar name="Mia" />
            <Avatar name="Alex" color="#ab4c17" />
          </div>
          <h2>
            Summer <mark>field guide</mark>
            <i>Mia</i>
          </h2>
          <div className="sr-art">
            <svg viewBox="0 0 340 134" width="100%">
              <defs>
                <linearGradient id="daybreak" x2="0" y2="1">
                  <stop stopColor="#cee8ff" />
                  <stop offset="1" stopColor="#fff0cb" />
                </linearGradient>
                <path id="pine" d="M0 0 8 20H5L12 33H-12L-5 20H-8Z" />
              </defs>
              <rect width="340" height="134" fill="url(#daybreak)" />
              <circle cx="254" cy="44" r="24" fill="#ffba45" />
              <path
                stroke="#21466b"
                strokeWidth="1.6"
                fill="none"
                strokeLinecap="round"
                d="M117 30q5 0 8 5q2-5 8-5m10-9q4 0 6 4q2-4 6-4"
              />
              <path
                fill="#fff"
                opacity=".8"
                d="M16 39Q20 30 32 31Q44 9 60 31Q72 28 79 39Z"
              />
              <path fill="#81b5f7" d="M0 74Q64 12 132 71T340 60V134H0Z" />
              <path fill="#346ce0" d="M0 108Q38 126 124 82T340 102V134H0Z" />
              <path fill="#064d48" d="M0 90Q68 73 156 117T340 78V134H0Z" />
              <g fill="#064d48">
                <use href="#pine" x="24" y="58" />
                <use href="#pine" x="43" y="66" />
                <use href="#pine" x="307" y="65" />
                <use href="#pine" x="320" y="51" />
              </g>
            </svg>
          </div>
          <div className="sr-lines" />
          <div className="sr-lines" />
          <div className="sr-lines">
            <i>Alex</i>
          </div>
        </div>
      </aside>
    </main>
  );
}
export function GoogleLabel() {
  return (
    <>
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24">
        <path
          fill="#4285F4"
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.57c2.09-1.92 3.27-4.75 3.27-8.09Z"
        />
        <path
          fill="#34A853"
          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.76c-.99.66-2.25 1.05-3.71 1.05-2.86 0-5.29-1.93-6.16-4.53H2.15v2.84A11 11 0 0 0 12 23Z"
        />
        <path
          fill="#FBBC05"
          d="M5.84 14.1a6.61 6.61 0 0 1 0-4.2V7.06H2.15a11 11 0 0 0 0 9.88Z"
        />
        <path
          fill="#EA4335"
          d="M12 5.37c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.57 10.57 0 0 0 12 1a11 11 0 0 0-9.85 6.06L5.84 9.9C6.71 7.3 9.14 5.37 12 5.37Z"
        />
      </svg>
      Continue with Google
    </>
  );
}
export function EmailDivider() {
  return <span className="sr-email-divider">or use email</span>;
}
