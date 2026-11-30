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
import { setPrivacy } from "../src/server/privacy.state.ts";
import { canUndo } from "../src/web/lib/etag.pin.ts";
import { outsideView, saveOutside } from "../src/web/lib/agent.outside.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { useTempHome } from "./test.home.ts";

// The browser's own write path (outsideView + saveOutside) against the real API handler and a temp HOME.
const ctx = useTempHome();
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

/** A raw write, as a page (or a second one) would send it. */
const send = async (method: string, path: string, body: unknown, etag: string) =>
  (await handleRequest(new Request(BASE + path, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, body: JSON.stringify(body) }), db, PORT, undefined, RW))!;

describe("privacy mode", () => {
  afterEach(() => setPrivacy(false));
  const GLOB = "~/hidden-notes/**"; // test-only

  test("GET, preview and write results carry a count only, and no HOME; writes keep the stored globs", async () => {
    await saveOutside("steward", [GLOB], (await policy()).etag);
    setPrivacy(true);
    const p = await policy();
    expect(p.globs_hidden).toBe(true);
    expect(await view()).toMatchObject({ on: true, count: 1, globs: [], stored: "previous" });
    const input = { preset: "strict", scope: "user", overrides: p.config!.overrides };
    const pre = await send("POST", "/api/policy/preview", input, p.etag);
    const preview = (await pre.clone().json()) as PolicyPreview;
    const put = await send("PUT", "/api/policy", { ...input, confirm: true }, preview.etag);
    const cell = await send("PATCH", "/api/policy/rows/steward", { web: "deny" }, (await policy()).etag);
    expect([pre.status, put.status, cell.status]).toEqual([200, 200, 200]);
    for (const text of [JSON.stringify(p), await pre.text(), await put.text(), await cell.text()]) {
      expect(text).not.toContain("hidden-notes");
      expect(text).not.toContain(ctx.home);
    }
    expect(stored()).toEqual({ steward: [GLOB] });
  });

  test("Off from a privacy view can be undone without the page ever seeing the globs, once and only until a newer change", async () => {
    await saveOutside("steward", [GLOB], (await policy()).etag);
    setPrivacy(true);
    const off = await saveOutside("steward", [], (await policy()).etag);
    expect(stored()).toEqual({ steward: [] });
    await saveOutside("steward", "previous", off.etag);
    expect(stored()).toEqual({ steward: [GLOB] });

    const again = await saveOutside("steward", [], (await policy()).etag);
    await send("PATCH", "/api/policy/rows/steward", { web: "deny" }, again.etag); // a newer change elsewhere
    expect((await send("PATCH", "/api/policy/rows/steward", { extraPaths: "previous" }, (await policy()).etag)).status).toBe(409);
    await expect(saveOutside("steward", "previous", again.etag)).rejects.toThrow();
    expect((await send("PATCH", "/api/policy/rows/coder", { extraPaths: "previous" }, again.etag)).status).toBe(409);
    expect(stored()).toEqual({ steward: [] });
  });

  test("two tabs, Off twice: Undo in either still restores the globs", async () => {
    await saveOutside("steward", [GLOB], (await policy()).etag);
    setPrivacy(true);
    const first = await saveOutside("steward", [], (await policy()).etag);
    const second = await saveOutside("steward", [], (await policy()).etag);
    expect(second.etag).toBe(first.etag);
    await saveOutside("steward", "previous", second.etag);
    expect(stored()).toEqual({ steward: [GLOB] });
  });

  test("off: the globs are in the response as before", async () => {
    await saveOutside("steward", [GLOB], (await policy()).etag);
    const p = await policy();
    expect(p.globs_hidden).toBeUndefined();
    expect(p.config!.extraPaths).toEqual({ steward: [GLOB] });
  });
});

describe("Undo carries the etag its save returned", () => {
  test("a newer change is never overwritten: 412", async () => {
    const before = await view();
    const mine = await saveOutside("steward", ["~/mine/**"], (await policy()).etag);
    await saveOutside("steward", ["~/newer/**"], (await policy()).etag);
    const pin = { etag: mine.etag, page: "x" };
    expect(canUndo(pin, (await policy()).etag)).toBe(false);
    await expect(saveOutside("steward", before.stored, pin.etag)).rejects.toThrow("changed outside");
    expect(stored()).toEqual({ steward: ["~/newer/**"] });
  });
});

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
