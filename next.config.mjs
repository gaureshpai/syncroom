/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep a single Yjs constructor identity across both sets of server routes.
  serverExternalPackages: ["yjs"],
};
export default nextConfig;
