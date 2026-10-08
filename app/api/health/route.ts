import { NextResponse } from "next/server";

export async function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  let schemaReady = false;
  if (url && key) {
    const response = await fetch(`${url}/rest/v1/rooms?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      cache: "no-store",
    });
    schemaReady = response.ok;
  }
  return NextResponse.json({
    service: "syncroom",
    status: "ok",
    persistence: schemaReady
      ? "supabase-postgres"
      : url && key
        ? "schema-required"
        : "unconfigured",
    transport: url && key ? "supabase-realtime" : "unconfigured",
  });
}
