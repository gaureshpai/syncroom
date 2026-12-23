import { editorAvailable } from "../../../lib/cutover";
import { siteMode, unavailable } from "../../../lib/site-mode";
import { healthReport } from "../../../lib/health";
import {
  deploymentReady,
  privateBucket,
  rpc,
} from "../../../lib/hosted/backend";
import { database } from "../../../lib/server/database";
export const maxDuration = 35;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function editorHealth() {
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
      ...(backend === "sqlite" &&
      /^syncroom-test-[a-f0-9-]{36}$/.test(
        process.env.SYNCROOM_TEST_INSTANCE ?? "",
      )
        ? { testInstance: process.env.SYNCROOM_TEST_INSTANCE }
        : {}),
    });
  } catch {
    return Response.json(
      { service: "syncroom", status: "unavailable" },
      { status: 503 },
    );
  }
}

export async function GET() {
  const mode = siteMode();
  if (mode === "blocked") return unavailable();
  if (mode === "editor")
    return (await editorAvailable()) ? editorHealth() : unavailable();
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
