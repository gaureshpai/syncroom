import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json({
    service: "syncroom",
    status: "ok",
    persistence: process.env.NEXT_PUBLIC_YJS_WEBSOCKET_URL
      ? "yjs-server"
      : "unconfigured",
    transport: process.env.NEXT_PUBLIC_YJS_WEBSOCKET_URL
      ? "y-websocket"
      : "unconfigured",
  });
}
