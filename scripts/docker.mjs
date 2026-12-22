import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

const name = "syncroom-test-" + randomUUID();
function docker(...args) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}
const run = (...args) =>
  execFileSync("docker", args, { windowsHide: true, stdio: "inherit" });
// No published Docker ports, network interfaces other than lo, or host mounts.
// Forward only the ephemeral loopback test port to the container's own loopback.
const connect = `const s=require("node:net").connect(3000,"127.0.0.1");
process.stdin.pipe(s).pipe(process.stdout);
s.on("close",()=>process.exit(0));s.on("error",()=>process.exit(1));`;
const sockets = new Set();
const server = createServer((socket) => {
  const child = spawn("docker", ["exec", "-i", name, "node", "-e", connect], {
    windowsHide: true,
  });
  sockets.add(socket);
  socket.on("error", () => socket.destroy());
  socket.on("close", () => {
    sockets.delete(socket);
    child.stdin.end();
  });
  child.stdin.on("error", () => socket.destroy());
  child.on("exit", () => socket.end());
  socket.pipe(child.stdin);
  child.stdout.pipe(socket);
});
docker("image", "inspect", "syncroom-root-deps:node24");
let created = false;
try {
  run(
    "build",
    "--no-cache",
    "--network=none",

    "-f",
    "Dockerfile.test",
    "-t",
    name,
    ".",
  );
  const id = docker(
    "run",
    "-d",
    "--network",
    "none",
    "--name",
    name,
    "--env",
    "SYNCROOM_TEST_INSTANCE=" + name,
    "--volume",
    "/data",
    name,
  );
  created = true;
  const [info] = JSON.parse(docker("inspect", id));
  assert.equal(info.HostConfig.NetworkMode, "none");
  assert.equal(info.Mounts.length, 1);
  assert.equal(info.Mounts[0].Type, "volume");
  assert.equal(info.Mounts[0].Destination, "/data");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  for (let attempt = 0; attempt < 25; attempt++) {
    const ok = await fetch(base + "/api/health", {
      signal: AbortSignal.timeout(5000),
    })
      .then(async (r) => r.ok && (await r.json()).persistence === "sqlite")
      .catch(() => false);
    if (ok) break;
    if (attempt === 24) throw Error("Container failed readiness");
    await wait(400);
  }
  console.log("Isolated Docker app ready", base);
  const cli = createRequire(import.meta.url)
    .resolve("playwright/package.json")
    .replace(/package\.json$/, "cli.js");
  const tests = spawn(
    process.execPath,
    [cli, "test", "--config=playwright.editor.config.mjs"],
    {
      stdio: "inherit",
      windowsHide: true,
      env: {
        ...process.env,
        SYNCROOM_TEST_URL: base,
        SYNCROOM_TEST_INSTANCE: name,
      },
    },
  );
  const [code] = await once(tests, "exit");
  assert.equal(code, 0, "Container browser suite failed");
  run("exec", name, "node", "scripts/check-storage.mjs");
  run("restart", "-t", "5", name);
  run("exec", name, "node", "scripts/check-storage.mjs", "--restart");
} catch (error) {
  if (created) run("logs", "--tail", "20", name);
  throw error;
} finally {
  server.close();
  for (const socket of sockets) socket.destroy();
  if (created) run("rm", "-fv", name);
  if (docker("image", "ls", "-q", name)) run("image", "rm", name);
}
