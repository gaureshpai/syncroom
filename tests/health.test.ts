import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { healthReport } from "../lib/health";

test("unconfigured health is unavailable and does not contact a backend", async () => {
  const report = await healthReport({}, async () => {
    throw new Error("Should not fetch");
  });
  assert.equal(report.status, 503);
  assert.equal(report.body.persistence, "unconfigured");
});
test("public auth readiness does not claim to verify database or Realtime", async () => {
  const report = await healthReport(
    { url: "https://backend.example", publicKey: "public" },
    async (input, init) => {
      assert.equal(String(input), "https://backend.example/auth/v1/health");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      assert.ok(init?.signal);
      return new Response("{}");
    },
  );
  assert.equal(report.status, 200);
  assert.equal(report.body.status, "configured");
  assert.equal(report.body.persistence, "unverified");
  assert.equal(report.body.transport, "unverified");
});

test("health probes reject cross-origin redirects without forwarding service credentials", async () => {
  let destinationRequests = 0;
  const destination = createServer((_request, response) => {
    destinationRequests++;
    response.end("[]");
  });
  const listen = (server: Server) =>
    new Promise<string>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      });
    });
  const close = (server: Server) =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  const destinationUrl = await listen(destination);
  let sourceRequests = 0;
  const source = createServer((request, response) => {
    sourceRequests++;
    assert.equal(request.headers.apikey, "test-service-secret");
    response.writeHead(302, { Location: destinationUrl });
    response.end();
  });
  try {
    const sourceUrl = await listen(source);
    const report = await healthReport({
      url: sourceUrl,
      publicKey: "test-public",
      serviceKey: "test-service-secret",
    });
    assert.equal(report.status, 503);
    assert.equal(report.body.persistence, "unavailable");
    assert.ok(sourceRequests > 0);
    assert.equal(destinationRequests, 0);
    assert.doesNotMatch(JSON.stringify(report), /test-service-secret/);
  } finally {
    await Promise.all([close(source), close(destination)]);
  }
});
test("server readiness checks both room and delta schemas without leaking credentials", async () => {
  const urls: string[] = [];
  const report = await healthReport(
    {
      url: "https://backend.example",
      publicKey: "public",
      serviceKey: "secret",
    },
    async (input) => {
      urls.push(String(input));
      return new Response("[]");
    },
  );
  assert.equal(report.status, 200);
  assert.equal(report.body.persistence, "supabase-postgres");
  assert.equal(urls.length, 2);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});
test("schema absence and network errors produce controlled degraded responses", async () => {
  const env = {
    url: "https://backend.example",
    publicKey: "public",
    serviceKey: "secret",
  };
  assert.equal(
    (await healthReport(env, async () => new Response("{}", { status: 404 })))
      .body.persistence,
    "schema-required",
  );
  const report = await healthReport(env, async () => {
    throw new Error("sensitive network details");
  });
  assert.equal(report.status, 503);
  assert.equal(report.body.persistence, "unavailable");
  assert.doesNotMatch(JSON.stringify(report), /sensitive/);
});

test("blank service credentials use the public key and auth failures do not imply missing SQL", async () => {
  for (const serviceKey of ["", "   ", undefined]) {
    const report = await healthReport(
      { url: "https://backend.example", publicKey: "public", serviceKey },
      async (input, init) => {
        assert.equal(new URL(String(input)).pathname, "/auth/v1/health");
        assert.equal(new Headers(init?.headers).get("apikey"), "public");
        return new Response("{}", { status: 404 });
      },
    );
    assert.equal(report.body.persistence, "unavailable");
  }
});
