import { editorAvailable } from "../../../../lib/cutover";
import { siteMode, unavailable } from "../../../../lib/site-mode";
import { type NextRequest, NextResponse } from "next/server";
import { HostedAuthError, hostedCallback } from "../../../../lib/hosted/auth";

import {
  checkHostedOrigin,
  deploymentReady,
} from "../../../../lib/hosted/backend";
import { RequestError } from "../../../../lib/server/auth";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  if (siteMode() !== "editor" || process.env.SYNCROOM_BACKEND !== "supabase")
    return unavailable();
  try {
    if (!deploymentReady()) return new Response(null, { status: 503 });
    if (process.env.SYNCROOM_BACKEND === "supabase") checkHostedOrigin(request);
    if (!(await editorAvailable())) return unavailable();
    return await hostedCallback(request);
  } catch (error) {
    if (error instanceof HostedAuthError || error instanceof RequestError)
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    throw error;
  }
}
