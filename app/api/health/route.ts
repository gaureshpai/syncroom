import { healthReport } from "../../../lib/health";

export async function GET() {
  const report = await healthReport({
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    publicKey:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
  return Response.json(report.body, {
    status: report.status,
    headers: { "Cache-Control": "no-store" },
  });
}
