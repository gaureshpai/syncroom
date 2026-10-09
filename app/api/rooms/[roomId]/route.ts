// Plain-text writes cannot preserve Yjs history. Collaboration uses the
// membership-protected Yjs store; this obsolete service-role API is retired.
function retired() {
  return Response.json(
    {
      error:
        "This API is retired. Use the authenticated room collaboration flow.",
    },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET() {
  return retired();
}

export async function PUT() {
  return retired();
}
