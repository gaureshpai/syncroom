export function siteUrl(browserOrigin?: string): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  const preview =
    process.env.VERCEL_ENV === "preview" ? process.env.VERCEL_URL : undefined;
  const candidate =
    browserOrigin ??
    (preview ? `https://${preview}` : configured) ??
    "http://localhost:3000";
  const url = new URL(candidate);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  )
    throw new Error("Invalid site URL configuration");
  return url.origin;
}
