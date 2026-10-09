type Environment = { url?: string; publicKey?: string; serviceKey?: string };
export async function healthReport(
  env: Environment,
  fetcher: typeof fetch = fetch,
) {
  const base = { service: "syncroom", transport: "unverified" };
  if (!env.url || !env.publicKey)
    return {
      status: 503,
      body: { ...base, status: "unconfigured", persistence: "unconfigured" },
    };
  try {
    const root = new URL(env.url);
    if (!["http:", "https:"].includes(root.protocol))
      throw new Error("Invalid Supabase URL");
    const key = env.serviceKey ?? env.publicKey;
    const paths = env.serviceKey
      ? [
          "/rest/v1/rooms?select=id&limit=0",
          "/rest/v1/yjs_updates?select=sequence&limit=0",
        ]
      : ["/auth/v1/health"];
    const responses = await Promise.all(
      paths.map((path) =>
        fetcher(new URL(path, root), {
          headers: { apikey: key, Authorization: `Bearer ${key}` },
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        }),
      ),
    );
    if (responses.some((response) => !response.ok))
      return {
        status: 503,
        body: {
          ...base,
          status: "degraded",
          persistence: responses.some(
            (r) => r.status === 404 || r.status === 400,
          )
            ? "schema-required"
            : "unavailable",
        },
      };
    return {
      status: 200,
      body: {
        ...base,
        status: env.serviceKey ? "ready" : "configured",
        persistence: env.serviceKey ? "supabase-postgres" : "unverified",
      },
    };
  } catch {
    return {
      status: 503,
      body: { ...base, status: "degraded", persistence: "unavailable" },
    };
  }
}
