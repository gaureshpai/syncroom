import { fork } from "node:child_process"; import { once } from "node:events"; import { writeFileSync, existsSync, readFileSync } from "node:fs"; import { SourceMap } from "node:module"; import { chromium } from "playwright"; import { longDocx } from "./scripts/docx-fixture.mjs";
const server = fork("./scripts/test-server.mjs", [], { env: { ...process.env, SYNCROOM_DB: "/tmp/perf.sqlite" } }); const [port] = await once(server, "message"); const base = "http://127.0.0.1:" + port;
writeFileSync("/tmp/long.docx", longDocx(1000));
const browser = await chromium.launch(); const page = await (await browser.newContext()).newPage(); const cdp = await page.context().newCDPSession(page);
await cdp.send("Performance.enable"); await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
const maps = new Map();
function where(f) { const path = ".next/static/" + f.url.split("/_next/static/")[1]; if (!f.url.includes("/_next/static/")) return f.functionName + " " + f.url.slice(-30);
  if (!maps.has(path)) maps.set(path, existsSync(path + ".map") ? new SourceMap(JSON.parse(readFileSync(path + ".map", "utf8"))) : null);
  const m = maps.get(path); const e = m?.findEntry(f.lineNumber, f.columnNumber); return (e?.name || f.functionName) + " " + (e?.originalSource?.replace(/.*node_modules\//, "").slice(-70) ?? path.slice(-25)) + ":" + ((e?.originalLine ?? f.lineNumber) + 1); }
async function measure(name, run) { const a = await metrics(); await cdp.send("Profiler.start"); const t = performance.now(); await run(); const wall = performance.now() - t; const { profile } = await cdp.send("Profiler.stop"); const b = await metrics(); const d = (k) => Math.round((b[k] - a[k]) * 1000);
  const self = new Map(), total = new Map(), nodes = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  profile.samples.forEach((id, i) => { const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000; const k = where(nodes.get(id).callFrame); self.set(k, (self.get(k) ?? 0) + dt); const seen = new Set(); for (let x = id; x; x = parent.get(x)) { const w = where(nodes.get(x).callFrame); if (!seen.has(w)) { seen.add(w); total.set(w, (total.get(w) ?? 0) + dt); } } });
  const top = (m, n) => [...m].sort((x, y) => y[1] - x[1]).slice(0, n).map(([k, v]) => `     ${v.toFixed(0)} ms ${k}`).join("\n");
  console.log(`\n## ${name} wall ${wall | 0} script ${d("ScriptDuration")} layout ${d("LayoutDuration")} (${b.LayoutCount - a.LayoutCount}) style ${d("RecalcStyleDuration")} (${b.RecalcStyleCount - a.RecalcStyleCount}) task ${d("TaskDuration")}\n  self\n${top(self, 14)}\n  total\n${top(total, 40)}`); }
const ed = '[aria-label="Document body"]';
await page.goto(base); await page.getByRole("button", { name: "Create account", exact: true }).click(); await page.locator("[name=name]").fill("P"); await page.locator("[name=email]").fill("p@example.org"); await page.locator("[name=password]").fill("test-only-password"); await page.getByRole("button", { name: "Create account", exact: true }).click();
await page.getByLabel("Word document").setInputFiles("/tmp/long.docx"); await page.waitForURL(/room=/, { timeout: 120000 }); await page.waitForSelector(ed, { timeout: 120000 }); await page.waitForTimeout(3000);
const open = async () => { await page.reload({ waitUntil: "commit" }); await page.waitForSelector(ed, { timeout: 120000 }); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r)))); };
const type = async () => { for (const c of "abcdefghijklmnopqrst") await page.keyboard.press(c); };
const place = async () => { const p = page.locator(ed + " > p").nth(2000); const t = performance.now(); await p.click(); console.log("click", (performance.now() - t) | 0); await page.keyboard.press("End"); await page.waitForTimeout(1500); };
await measure("open", open); await page.waitForTimeout(3000);
await measure("idle 5s", () => page.waitForTimeout(5000));
await place(); await measure("type baseline", type); await page.waitForTimeout(2500);
console.log("removed", await page.evaluate(() => { let n = 0; for (const s of document.styleSheets) { try { const go = (r) => { for (let i = r.cssRules.length - 1; i >= 0; i--) { if (r.cssRules[i].selectorText?.includes(".room-long")) { r.deleteRule(i); n++; } else if (r.cssRules[i].cssRules?.length) go(r.cssRules[i]); } }; go(s); } catch {} } return n; }));
await page.waitForTimeout(3000); await measure("type without content-visibility", type); await page.waitForTimeout(2500);
await page.addStyleTag({ content: ".room-long .tiptap > * {content-visibility:auto;contain-intrinsic-size:auto 1.6em}" });
await page.waitForTimeout(3000); await measure("type with plain content-visibility", type);
server.kill(); await browser.close(); process.exit(0);
