import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runBudget } from "../src/commands/budget.command.ts";
import { applyConfig, configEtag } from "../src/config/config.apply.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError } from "../src/host/host.client.ts";
import { makeSmartModule } from "../src/server/smart.api.ts";
import { useTempHome } from "./test.home.ts";

// Once config.json is saved, nothing that fails afterwards may look like a failed save: retrying "+$5" would add it twice.

const ctx = useTempHome();
const NOW = new Date(2026, 10, 25, 15, 30); // test-only: local
const TOKEN = "t".repeat(64); // test-only
const BASE = "http://127.0.0.1:5757";
let db: Database;
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), "{}");
  db = openDb();
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { db.close(); warn.mockRestore(); });

const smart = () => JSON.parse(readFileSync(configPath(), "utf8")).smart;
/** A clock that works for the validation before the save and fails the view after it. */
const failsAfterSave = () => { let n = 0; return () => { if (n++) throw new Error("view failed"); return NOW; }; };
const refuse = async () => { throw new HostCallError("boom", 500); };
async function send(method: string, path: string, body: unknown, call: () => Promise<unknown>, now = () => NOW) {
  const req = new Request(BASE + path, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": configEtag(readFileSync(configPath(), "utf8")) }, body: JSON.stringify(body) });
  const res = (await makeSmartModule({ call, now }).write(req, db, path, { readOnly: false, token: TOKEN }, 5757))!;
  return { status: res.status, body: (await res.json()) as { pushed: boolean; state?: unknown; warnings: string[] } };
}

describe("a save stands", () => {
  test("applyConfig: a throwing underLock keeps the save and logs why", async () => {
    const r = await applyConfig((c) => ({ ...c, hiddenProjects: ["/srv/a"] }), { underLock: async () => { throw new Error("db is locked"); } });
    expect(r.etag).toBe(configEtag(readFileSync(configPath(), "utf8")));
    expect(JSON.parse(readFileSync(configPath(), "utf8")).hiddenProjects).toEqual(["/srv/a"]);
    expect(String(warn.mock.calls[0]?.[0])).toContain("db is locked");
  });

  test("+$5 with an unreadable view: 200, pushed false, added once, the host not called", async () => {
    let calls = 0;
    const r = await send("POST", "/api/budget/override", { confirm: true }, async () => { calls++; }, failsAfterSave());
    expect(r).toEqual({ status: 200, body: { pushed: false, warnings: [] } });
    expect([smart().budgetOverride.extraUsd, calls]).toEqual([5, 0]);
  });

  test("+$5 with a host that refuses it: 200 with the view, pushed false", async () => {
    const r = await send("POST", "/api/budget/override", { confirm: true }, refuse);
    expect([r.status, r.body.pushed, !!r.body.state, smart().budgetOverride.extraUsd]).toEqual([200, false, true, 5]);
  });

  test("limits with an unreadable view: 200, pushed false", async () => {
    const r = await send("PUT", "/api/smart", { budget: { dailyUsd: 9 } }, async () => ({}), failsAfterSave());
    expect(r).toEqual({ status: 200, body: { pushed: false, warnings: [] } });
    expect(smart().budget.dailyUsd).toBe(9);
  });

  test("the CLI: add and set succeed when the view or the host fails", async () => {
    const out: string[] = [];
    const run = (args: string[], call: () => Promise<unknown>) => runBudget(args, { out: (t) => void out.push(t), now: () => NOW, call });
    expect(await run(["add"], refuse)).toBe(0);
    expect(out.at(-1)).toBe("budget override +$5.00 today; host not updated (it applies on the next sync)");
    db.close();
    for (const f of new Bun.Glob("*.db*").scanSync(ctx.app)) writeFileSync(join(ctx.app, f), "not a database".repeat(100));
    expect(await run(["add"], async () => ({}))).toBe(0);
    expect(out.at(-1)).toBe("budget override +$10.00 today; host not updated (it applies on the next sync)");
    expect(await run(["set", "--daily", "7"], async () => ({}))).toBe(0);
    expect(out.at(-1)).toBe("budget updated; the host takes it on the next sync");
    expect([smart().budgetOverride.extraUsd, smart().budget.dailyUsd]).toEqual([10, 7]);
  });
});
