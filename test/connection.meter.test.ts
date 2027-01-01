import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadList, writeList } from "../src/claude/connection.store.ts";
import { quotaRead, setCentral } from "../src/claude/connections.state.ts";
import type { ConnMeter } from "../src/claude/connections.types.ts";
import { openDb } from "../src/db/db.schema.ts";
import { wireConnections } from "../src/host/connection.wiring.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { makeClaudeConnectionModule } from "../src/server/claude.connection.api.ts";
import { connMeter } from "../src/server/claude.connection.meter.ts";
import { useTempHome } from "./test.home.ts";

// GET /api/claude/connections/meter: the real host handler and state file, a made-up proxy and clock, never a token out.
useTempHome();
const SECRET = "sk-test-meter-token-wxyz"; // test-only
const PROXY = "https://proxy.example.test"; // test-only
const MIN = 60_000;
const entry = { id: "a", name: "A", kind: "token" as const, baseUrl: PROXY, token: SECRET, tokenSetAt: "" };

let db: Database;
let host: { stop(): void } | null = null;
let wiring: ReturnType<typeof wireConnections>;
let clock = 0;
let answer: { status: number; body: unknown };

beforeEach(() => {
  db = openDb();
  writeList({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [entry] }, "none");
  clock = Date.now();
  answer = { status: 200, body: { used: 8_718_842, limit: 10_000_000, remaining: 1_281_158, upstream: null } };
  const fetch = (async () => Response.json(answer.body, { status: answer.status })) as unknown as typeof globalThis.fetch;
  const reg = { useConnections: () => undefined, list: () => [] };
  wiring = wireConnections(reg as never, { notify: () => undefined, log: () => undefined, reminded: { read: () => ({}), write: () => undefined }, env: {}, quota: { fetch, now: () => clock } });
  host = serveHost({
    handlers: {
      ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 0, version: "test" }),
      "connections.look": wiring.handlers["connections.look"],
      "connections.usedBy": wiring.handlers["connections.usedBy"],
    } as unknown as HostHandlers,
    log: () => {},
  });
});
afterEach(() => {
  wiring.dispose();
  host?.stop();
  db.close();
});

const get = async (query = "") => {
  const r = new Request(`http://127.0.0.1:5791/api/claude/connections/meter${query}`);
  const res = (await makeClaudeConnectionModule().read(db, new URL(r.url), r)) as Response;
  const text = await res.text();
  expect(text).not.toContain(SECRET);
  return { status: res.status, body: JSON.parse(text) as ConnMeter };
};

describe("connection meter", () => {
  test("the numbers of this ask, to one decimal; no speed from one reading", async () => {
    const { status, body } = await get("?chat=unknown");
    expect(status).toBe(200);
    expect(body).toMatchObject({ entry: { id: "a", name: "A" }, inUse: false, told: "quota", central: {} });
    expect(body.quota).toEqual({ used: 8_718_842, limit: 10_000_000, left: 1_281_158, usedPct: 87.2, at: new Date(clock).toISOString(), perHour: null, emptyAt: null });
  });

  test("speed and empty time, a full quota, and only central windows that have not reset", async () => {
    const now = clock;
    quotaRead(entry, { used: 1_000_000, limit: 10_000_000 }, new Date(now - 10 * MIN));
    quotaRead(entry, { used: 1_100_000, limit: 10_000_000 }, new Date(now - 5 * MIN));
    answer.body = { used: 1_200_000, limit: 10_000_000, remaining: 8_800_000, upstream: null };
    setCentral(PROXY, {
      fiveHour: { pct: 40, resetsAt: new Date(now - MIN).toISOString(), at: new Date(now - 10 * MIN).toISOString() },
      sevenDay: { pct: 12, resetsAt: null, at: new Date(now).toISOString(), warned: 80 },
    });
    const { body } = await get();
    expect(body.quota).toMatchObject({ perHour: 1_200_000, emptyAt: new Date(now + (8_800_000 / 1_200_000) * 3_600_000).toISOString() });
    expect(body.central).toEqual({ sevenDay: { pct: 12, resetsAt: null, at: new Date(now).toISOString() } });
    clock += MIN;
    answer.body = { used: 11_000_000, limit: 10_000_000, remaining: 0, upstream: null };
    expect((await connMeter(undefined, () => clock)).quota).toMatchObject({ left: 0, usedPct: 100, emptyAt: null });
  });

  test("no quota for a proxy that does not count or is unlimited; 'late' keeps the old numbers", async () => {
    await get();
    clock += MIN;
    answer = { status: 500, body: {} };
    expect((await get()).body).toMatchObject({ told: "late", quota: { used: 8_718_842 } });
    clock += 10 * MIN;
    answer = { status: 404, body: {} };
    expect((await get()).body).toMatchObject({ entry: { id: "a" }, told: "untold", quota: null });
    clock += 361 * MIN;
    answer = { status: 200, body: { used: 1, limit: "unlimited", remaining: "unlimited", upstream: null } };
    expect((await get()).body).toMatchObject({ told: "unlimited", quota: null });
  });

  test("an empty list has no entry", async () => {
    writeList({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [] }, loadList().etag);
    expect((await get("?chat=m1")).body).toEqual({ entry: null, inUse: false, told: "untold", quota: null, central: {} });
  });

  test("host down: 503 that says the host can be started, as every other card's read", async () => {
    host?.stop();
    host = null;
    const { status, body } = await get();
    expect([status, (body as unknown as { action: string }).action]).toEqual([503, "start-host"]);
  });
});
