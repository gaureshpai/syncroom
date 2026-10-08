import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json({
    service: "syncroom",
    status: "ok",
    persistence:
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
        ? "supabase-postgres"
        : "unconfigured",
    transport:
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
        ? "supabase-realtime"
        : "unconfigured",
  });
}
