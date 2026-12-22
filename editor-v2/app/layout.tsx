import "./globals.css";
export const metadata = {
  title: "Syncroom | Collaborative documents",
  description: "Write together in private, locally hosted Yjs rooms.",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
