import { NextResponse } from "next/server";
import { getSupabaseServerClient } from "../../../../lib/supabase-server";

type RouteContext = { params: Promise<{ roomId: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { roomId } = await context.params;
  const supabase = getSupabaseServerClient();
  if (!supabase)
    return NextResponse.json({ roomId, source: "local-demo", document: null });
  const { data, error } = await supabase
    .from("documents")
    .select("id,title,content,updated_at")
    .eq("id", roomId)
    .maybeSingle();
  if (error)
    return NextResponse.json({ error: "Could not load room" }, { status: 500 });
  return NextResponse.json({ roomId, source: "supabase", document: data });
}

export async function PUT(request: Request, context: RouteContext) {
  const { roomId } = await context.params;
  const body = (await request.json().catch(() => null)) as {
    content?: string;
    title?: string;
  } | null;
  if (typeof body?.content !== "string")
    return NextResponse.json({ error: "content is required" }, { status: 400 });
  const supabase = getSupabaseServerClient();
  if (!supabase)
    return NextResponse.json({ roomId, source: "local-demo", saved: false });
  const { error } = await supabase.from("documents").upsert({
    id: roomId,
    title: body.title ?? "Quiet room notes",
    content: body.content,
    updated_at: new Date().toISOString(),
  });
  if (error)
    return NextResponse.json({ error: "Could not save room" }, { status: 500 });
  return NextResponse.json({ roomId, source: "supabase", saved: true });
}
