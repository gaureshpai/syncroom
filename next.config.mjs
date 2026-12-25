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
      source: "/:path((?!api(?:/|$)|_next(?:/|$)).*)",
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
  // Keep a single Yjs constructor identity across both sets of server routes.
  serverExternalPackages: ["yjs"],
  redirects: () => canonicalRedirects(),
};
export default nextConfig;
