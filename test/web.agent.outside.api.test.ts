import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { run } from "../src/cli.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { PolicyPreview, PolicyResponse } from "../src/server/policy.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { outsideView, saveOutside } from "../src/web/lib/agent.outside.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { useTempHome } from "./test.home.ts";

// The browser's own write path (outsideView + saveOutside) against the real API handler and a temp HOME.
useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
// test-only: the earlier steward defaults, which the server reads back as "none" unless the owner chose them
const OLD_DEFAULT = ["~/.claude/CLAUDE.md", "**/CLAUDE.md", "**/CLAUDE.local.md", "~/.claude/projects/*/memory/**"];
const agent = { name: "steward", kind: "preset" } as const;
const realFetch = globalThis.fetch;
let db: Database;

const stored = () => (existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), "utf8")).policy.extraPaths : undefined);
const policy = async () => (await (await handleRequest(new Request(`${BASE}/api/policy`), db, PORT, undefined, RW))!.json()) as PolicyResponse;
const view = async () => outsideView(await policy(), agent)!;

beforeEach(async () => {
  db = openDb();
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: TOKEN });
    const headers = new Headers(init?.headers);
    headers.set("origin", BASE);
    return (await handleRequest(new Request(BASE + url, { ...init, headers }), db, PORT, undefined, RW))!;
  }) as unknown as typeof fetch;
  const input = { preset: "balanced", scope: "user" };
  const p = (await (await handleRequest(new Request(`${BASE}/api/policy/preview`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(input) }), db, PORT, undefined, RW))!.json()) as PolicyPreview;
  const put = await handleRequest(new Request(`${BASE}/api/policy`, { method: "PUT", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": p.etag }, body: JSON.stringify({ ...input, confirm: true }) }), db, PORT, undefined, RW);
  expect(put!.status).toBe(200);
});
afterEach(() => { globalThis.fetch = realFetch; resetSession(); db.close(); });

describe("outside access: off and Undo through the real API", () => {
  test("Off stores an explicit none; Undo of a list equal to an old default keeps it on", async () => {
    await saveOutside("steward", OLD_DEFAULT, (await policy()).etag); // what the owner chose; stored so it is not migrated away
    const before = await view();
    expect(before.on).toBe(true);
    expect([...before.globs].sort()).toEqual([...OLD_DEFAULT].sort());

    const res = await saveOutside("steward", [], (await policy()).etag); // what the card sends for Off
    expect(stored()).toEqual({ steward: [] }); // explicit none, as `policy set-paths steward none`
    expect(await view()).toMatchObject({ on: false, stored: [] });
    expect(JSON.parse(readFileSync(policySnapshotPath(), "utf8")).extraPaths).toBeUndefined();
    expect(res.etag).toBe((await policy()).etag);

    await saveOutside("steward", before.stored, res.etag); // Undo
    const after = await view();
    expect(after.on).toBe(true);
    expect([...after.globs].sort()).toEqual([...OLD_DEFAULT].sort());
    expect(JSON.parse(readFileSync(policySnapshotPath(), "utf8")).extraPaths.steward).toHaveLength(OLD_DEFAULT.length);
  });

  test("Undo of an On restores the exact earlier state: unset goes back to unset, explicit none to none", async () => {
    const unset = await view();
    expect(unset.stored).toBeNull();
    const on = await saveOutside("steward", ["~/notes/**"], (await policy()).etag);
    expect((await view()).on).toBe(true);
    await saveOutside("steward", unset.stored, on.etag);
    expect(stored()).toBeUndefined();

    await saveOutside("steward", [], (await policy()).etag);
    const none = await view();
    expect(none.stored).toEqual([]);
    const again = await saveOutside("steward", ["~/notes/**"], (await policy()).etag);
    await saveOutside("steward", none.stored, again.etag);
    expect(stored()).toEqual({ steward: [] });
  });
});
