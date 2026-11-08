export function configuredSiteUrl(browserOrigin?: string): string | undefined {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const preview =
    process.env.VERCEL_ENV === "preview" ? process.env.VERCEL_URL : undefined;
  const candidate =
    browserOrigin ??
    (preview ? `https://${preview}` : configured || undefined) ??
    (process.env.NODE_ENV === "development" &&
    (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === "development")
      ? "http://localhost:3000"
      : undefined);
  if (!candidate) return undefined;
  const url = new URL(candidate);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  )
    throw new Error("Invalid site URL configuration");
  return url.origin;
}

export function siteUrl(browserOrigin?: string): string {
  const origin = configuredSiteUrl(browserOrigin);
  if (!origin) throw new Error("Site URL configuration is required");
  return origin;
}
