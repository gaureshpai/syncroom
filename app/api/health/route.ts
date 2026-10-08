import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json({
    service: "syncroom",
    status: "ok",
    persistence:
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY
        ? "supabase"
        : "local-demo",
    transport: process.env.NEXT_PUBLIC_YJS_WEBSOCKET_URL
      ? "y-websocket"
      : "broadcast-channel",
  });
}
