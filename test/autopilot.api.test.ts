import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { AutopilotResponse } from "../src/server/autopilot.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => db.close());

const call = async (init?: RequestInit, session: WriteSession = RW) => (await handleRequest(new Request(`${BASE}/api/autopilot`, init), db, PORT, undefined, session))!;
const get = async (session?: WriteSession) => (await (await call(undefined, session)).json()) as AutopilotResponse;
const patch = async (body: unknown, match?: string, session?: WriteSession) =>
  call({ method: "PATCH", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": match ?? (await get()).etag }, body: JSON.stringify(body) }, session);

test("GET returns the effective value and an etag, also read-only", async () => {
  expect(await get()).toEqual({ autopilot: true, etag: "none" });
  expect((await get(RO)).autopilot).toBe(true);
});

test("PATCH round-trips through config.json", async () => {
  const res = await patch({ autopilot: false });
  expect(res.status).toBe(200);
  expect(((await res.json()) as AutopilotResponse).autopilot).toBe(false);
  expect(JSON.parse(readFileSync(configPath(), "utf8")).autopilot).toBe(false);
  expect((await get()).autopilot).toBe(false);
  expect((await (await patch({ autopilot: true })).json() as AutopilotResponse).autopilot).toBe(true);
});

test("a stale etag is 412, a non-boolean is 400, a missing If-Match is 428, read-only is 403", async () => {
  expect((await patch({ autopilot: false }, "stale")).status).toBe(412);
  expect((await patch({ autopilot: "no" })).status).toBe(400);
  expect((await patch({})).status).toBe(400);
  const none = await call({ method: "PATCH", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" });
  expect(none.status).toBe(428);
  expect((await patch({ autopilot: false }, "none", RO)).status).toBe(403);
  expect((await get()).autopilot).toBe(true);
});
