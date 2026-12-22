/** Never translate a legacy write or return success to a stale client. */
export function retired() {
  return Response.json(
    {
      error:
        "Legacy collaboration is closed here. Keep your old tab open, download its text and contact the room owner for recovery.",
    },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
