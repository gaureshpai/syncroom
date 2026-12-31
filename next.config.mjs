// Anything not listed here is unrestricted on purpose. Limiting scripts or
// connections needs a check in every browser and site mode first.
const contentPolicy = [
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/** Visitors on another production address cannot sign in there, because
 * sessions belong to one origin. Send them to the same page on the real site.
 * Previews keep their own address, and API calls are left to fail closed. */
export function canonicalRedirects(env = process.env) {
  if (
    env.VERCEL_ENV !== "production" ||
    env.SYNCROOM_SITE_MODE !== "editor" ||
    !URL.canParse(env.NEXT_PUBLIC_SITE_URL ?? "")
  )
    return [];
  const { origin, hostname, protocol } = new URL(env.NEXT_PUBLIC_SITE_URL);
  if (protocol !== "https:") return [];
  return [
    {
      // The homepage checks origin-local drafts before leaving the alias.
      source: "/:path((?!api(?:/|$)|_next(?:/|$)).+)",
      missing: [{ type: "host", value: hostname.replaceAll(".", "\\.") }],
      destination: origin + "/:path",
      // Temporary, so browsers forget it if the address changes again.
      permanent: false,
    },
  ];
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  productionBrowserSourceMaps: true,
  // Keep a single Yjs constructor identity across both sets of server routes.
  serverExternalPackages: ["yjs"],
  redirects: () => canonicalRedirects(),
  headers: () => [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: contentPolicy },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        // Invitation links hold a secret in the query.
        { key: "Referrer-Policy", value: "same-origin" },
        {
          key: "Permissions-Policy",
          value: "camera=(), microphone=(), geolocation=()",
        },
      ],
    },
    {
      // Headers set here replace a route's own. Keep the callback's stricter one.
      source: "/api/auth/callback",
      headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
    },
  ],
};
export default nextConfig;
