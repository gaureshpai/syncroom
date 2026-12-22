import { rpc } from "./hosted/backend";
import { siteMode } from "./site-mode";

/** Refuse to open an empty or unfenced hosted store, even if the flag was set early. */
export async function editorAvailable() {
  if (siteMode() !== "editor") return false;
  if (process.env.SYNCROOM_BACKEND === "sqlite") return true;
  try {
    const result = await rpc(
      null,
      { action: "cutover" },
      AbortSignal.timeout(5000),
    );
    return result.fenced === true;
  } catch {
    return false;
  }
}
