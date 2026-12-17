import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { changeSleep } from "../src/policy/sleep.control.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { SleepState } from "../src/server/policy.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

// GET /api/policy/sleep: the state the page's sleep control reads, in read-only mode too.

const ctx = useTempHome();
const PORT = 5757; // test-only: only part of a Request URL, nothing listens
const RO: WriteSession = { readOnly: true, token: null };
let db: Database;

const state = async () => {
  const res = await handleRequest(new Request(`http://127.0.0.1:${PORT}/api/policy/sleep`), db, PORT, undefined, RO) as Response;
  return { status: res.status, body: (await res.json()) as SleepState };
};

beforeEach(async () => {
  db = openDb();
  mkdirSync(join(ctx.home, "repo", ".git"), { recursive: true });
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setProtect(c, "ask"));
});
afterEach(() => db.close());

describe("GET /api/policy/sleep", () => {
  test("awake: no sleep, an etag, no blocker", async () => {
    const { status, body } = await state();
    expect(status).toBe(200);
    expect(body).toMatchObject({ sleep: null, blocker: null });
    expect(body.etag).toMatch(/^[0-9a-f]{64}$/);
  });

  test("asleep: the window with who started it and why, and the etag moves with the change", async () => {
    const before = (await state()).body.etag;
    await changeSleep({
      action: "on", input: { projectDir: realpathSync(join(ctx.home, "repo")), scope: "managers", for: "4h" }, reason: "overnight refactor",
      caller: { agent: true, id: "m1", by: "manager:m1" }, devHook: true,
    });
    const { body } = await state();
    expect(body.sleep).toMatchObject({ state: "asleep", by: "manager:m1", reason: "overnight refactor" });
    expect(body.etag).not.toBe(before);
  });
});
