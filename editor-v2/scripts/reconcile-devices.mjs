import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as Y from "yjs";
import { pathToFileURL } from "node:url";

const scopeFields = ["account", "origin", "backend", "roomId"];
const decode = (value) => {
  if (
    typeof value !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  )
    throw Error("invalid base64 update");
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.toString("base64") !== value)
    throw Error("invalid update");
  return bytes;
};
export function reconcile(report, expected) {
  const errors = [];
  if (
    !report ||
    typeof report !== "object" ||
    report.format !== "syncroom-device-report-v1"
  )
    return {
      status: "blocked",
      errors: ["unsupported report format"],
      devices: [],
    };
  if (!["sqlite", "supabase"].includes(report.backend))
    errors.push("invalid backend");
  for (const key of [...scopeFields, "devices"])
    if (!(key in (report ?? {}))) errors.push(`missing ${key}`);
  for (const key of scopeFields)
    if (
      typeof expected?.[key] !== "string" ||
      !expected[key].trim() ||
      report?.[key] !== expected[key]
    )
      errors.push(`${key} mismatch`);
  if (
    !Array.isArray(expected?.deviceIds) ||
    !expected.deviceIds.length ||
    expected.deviceIds.some((id) => typeof id !== "string" || !id.trim()) ||
    new Set(expected.deviceIds).size !== expected.deviceIds.length
  )
    errors.push("expected device IDs are invalid or duplicated");
  if (!Array.isArray(report?.devices)) errors.push("devices must be an array");
  const expectedIds = new Set(
    Array.isArray(expected?.deviceIds) ? expected.deviceIds : [],
  );
  const found = new Set();
  const keys = new Set();
  const checked = [];
  for (const item of Array.isArray(report?.devices) ? report.devices : []) {
    if (
      !item ||
      typeof item.id !== "string" ||
      !expectedIds.has(item.id) ||
      found.has(item.id)
    ) {
      errors.push("unexpected or duplicate device ID");
      continue;
    }
    found.add(item.id);
    if (!Array.isArray(item.records)) errors.push("missing record list");
    if (!["pending", "none", "unknown"].includes(item.evidence)) {
      errors.push(`invalid evidence for ${item.id}`);
      continue;
    }
    if (item.evidence === "unknown")
      errors.push(`unknown pending state for ${item.id}`);
    if (item.evidence === "none" && item.records?.length)
      errors.push(`records conflict with no-pending claim for ${item.id}`);
    if (
      item.evidence === "pending" &&
      (!Array.isArray(item.records) || !item.records.length)
    )
      errors.push(`pending records missing for ${item.id}`);
    for (const record of Array.isArray(item.records) ? item.records : []) {
      const prefix = `syncroom:${report.backend === "supabase" ? "supabase:" : ""}outbox:${report.account}:${report.roomId}:`;
      if (
        !record ||
        typeof record.key !== "string" ||
        !record.key.startsWith(prefix) ||
        !/^[a-zA-Z0-9_-]+:[0-9]+$/.test(record.key.slice(prefix.length)) ||
        (item.clientId !== "multiple" &&
          record.key.slice(prefix.length).split(":")[0] !== item.clientId)
      ) {
        errors.push(`out-of-scope key for ${item.id}`);
        continue;
      }
      if (keys.has(record.key)) errors.push("duplicate outbox key");
      keys.add(record.key);
      try {
        const update = decode(record.update);
        const doc = new Y.Doc();
        const cursor = { arr: update, pos: 0 };
        Y.readUpdateV2(cursor, doc, null, new Y.UpdateDecoderV1(cursor));
        if (cursor.pos !== update.length) throw Error("trailing bytes");
        doc.destroy();
        checked.push({ device: item.id, bytes: update.byteLength });
      } catch {
        errors.push(`invalid Yjs update for ${item.id}`);
      }
    }
  }
  for (const id of expectedIds)
    if (!found.has(id)) errors.push(`missing expected device ${id}`);
  return {
    status: errors.length ? "blocked" : "ready-for-manual-merge",
    errors,
    devices: checked,
  };
}

async function main() {
  if (process.argv[2] === "--self-test") {
    const doc = new Y.Doc();
    doc.getText("document").insert(0, "pending");
    const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
    doc.destroy();
    const expected = {
      account: "a",
      origin: "https://app",
      backend: "supabase",
      roomId: "r",
      deviceIds: ["laptop", "phone"],
    };
    const record = { key: "syncroom:supabase:outbox:a:r:tab:0", update };
    const good = {
      format: "syncroom-device-report-v1",
      ...expected,
      devices: [
        {
          id: "laptop",
          clientId: "tab",
          evidence: "pending",
          records: [record],
        },
        { id: "phone", clientId: "other", evidence: "none", records: [] },
      ],
    };
    assert.equal(reconcile(good, expected).status, "ready-for-manual-merge");
    for (const bad of [
      { ...good, devices: good.devices.slice(0, 1) },
      {
        ...good,
        devices: good.devices.map((d) =>
          d.id === "phone" ? { ...d, evidence: "unknown" } : d,
        ),
      },
      {
        ...good,
        devices: [
          { ...good.devices[0], records: [{ ...record, key: "wrong" }] },
          good.devices[1],
        ],
      },
      {
        ...good,
        devices: [
          { ...good.devices[0], records: [{ ...record, update: "invalid" }] },
          good.devices[1],
        ],
      },
      { ...good, account: "other" },
    ])
      assert.equal(reconcile(bad, expected).status, "blocked");
    console.log(
      "PASS typed device inventory, missing evidence, scope and Yjs validation",
    );
    const tabs = {
      ...good,
      devices: [
        {
          ...good.devices[0],
          clientId: "multiple",
          records: [
            record,
            { ...record, key: record.key.replace("tab:0", "tab2:1") },
          ],
        },
        good.devices[1],
      ],
    };
    assert.equal(reconcile(tabs, expected).status, "ready-for-manual-merge");
    assert.equal(
      reconcile(
        {
          ...tabs,
          devices: [
            {
              ...tabs.devices[0],
              records: [{ ...record, key: record.key + "junk" }],
            },
            good.devices[1],
          ],
        },
        expected,
      ).status,
      "blocked",
    );
  } else if (process.argv[2] === "--") {
    const [expectedPath, ...reportPaths] = process.argv.slice(3);
    if (!expectedPath || !reportPaths.length)
      throw Error(
        "usage: node scripts/reconcile-devices.mjs -- expected.json report1.json [report2.json ...]",
      );
    const expected = JSON.parse(await readFile(expectedPath, "utf8"));
    const reports = await Promise.all(
      reportPaths.map(async (path) => JSON.parse(await readFile(path, "utf8"))),
    );
    if (
      reports.some(
        (item) =>
          item?.format !== "syncroom-device-report-v1" ||
          !Array.isArray(item.devices) ||
          item.devices.length === 0 ||
          scopeFields.some((k) => item[k] !== expected[k]),
      )
    ) {
      console.log(
        JSON.stringify({
          status: "blocked",
          errors: ["report scope or format mismatch"],
        }),
      );
      process.exitCode = 2;
      return;
    }
    const report = {
      ...reports[0],
      devices: reports.flatMap((item) => item.devices ?? []),
    };
    const result = reconcile(report, expected);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "ready-for-manual-merge") process.exitCode = 2;
  } else
    throw Error("Expected -- expected.json report1.json [report2.json ...]");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch(() => {
    console.error("Blocked. Check arguments, file access and JSON format.");
    process.exitCode = 2;
  });
