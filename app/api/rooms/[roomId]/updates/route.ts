import { createRoomUpdateHandler } from "../../../../../lib/room-update-handler";

export async function POST(
  request: Request,
  context: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await context.params;
  return createRoomUpdateHandler({
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    fetch,
  })(request, roomId);
}
