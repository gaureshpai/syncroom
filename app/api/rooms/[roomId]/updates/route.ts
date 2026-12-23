import { siteMode, unavailable } from "../../../../../lib/site-mode";
import { retired } from "../../../../../app/api/retired";
import {
  createRoomUpdateHandler,
  createRoomUpdateReadinessHandler,
} from "../../../../../lib/room-update-handler";

export async function POST(
  request: Request,
  context: { params: Promise<{ roomId: string }> },
) {
  const mode = siteMode();
  if (mode !== "legacy") return mode === "editor" ? retired() : unavailable();
  const { roomId } = await context.params;
  return createRoomUpdateHandler({
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    fetch,
  })(request, roomId);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ roomId: string }> },
) {
  const mode = siteMode();
  if (mode !== "legacy") return mode === "editor" ? retired() : unavailable();
  const { roomId } = await context.params;
  return createRoomUpdateReadinessHandler({
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    fetch,
  })(request, roomId);
}
