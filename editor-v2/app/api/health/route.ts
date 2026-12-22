import {
  deploymentReady,
  privateBucket,
  rpc,
} from "../../../lib/hosted/backend";
import { database } from "../../../lib/server/database";
export const maxDuration = 35;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    if (!deploymentReady()) throw Error();
    const backend = process.env.SYNCROOM_BACKEND || "sqlite";
    if (backend === "supabase") {
      const { settings } = await import("../../../lib/hosted/auth");
      settings();
      const [databaseHealth] = await Promise.all([
        rpc(null, { action: "health" }),
        privateBucket(),
      ]);
      if (!databaseHealth.ok) throw Error();
    } else if (backend === "sqlite")
      database().prepare("SELECT id FROM rooms LIMIT 1").get();
    else throw Error();
    return Response.json({
      service: "syncroom",
      status: "ok",
      persistence: backend,
      transport: "http",
    });
  } catch {
    return Response.json(
      { service: "syncroom", status: "unavailable" },
      { status: 503 },
    );
  }
}
