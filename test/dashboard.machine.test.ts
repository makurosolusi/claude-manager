import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { parsePsRows, type PsRow, type RowsResult } from "../src/machine/process.scan.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { MachineResponse } from "../src/server/machine.api.ts";
import { createMachineScanner, MACHINE_CACHE_MS } from "../src/server/machine.scanner.ts";
import type { ProcClass, ProcRow } from "../src/server/machine.types.ts";

const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const CTX = { selfPid: 1, selfPpid: 1, roots: [] as string[] };
// test-only fixture: one stale dashboard and one Claude Code process
const PS = parsePsRows(`
 300     1  501  1-02:00:00  90000   0.0 Ss ?? claude-manager dashboard --port 5800
 500     1  501     03:00:00 200000  0.0 Ss ?? claude
`, null);
const row = (pid: number, cls: ProcClass, rssMb: number, killable = false): ProcRow =>
  ({ pid, ppid: 1, cls, label: cls, rssMb, cpu: 0, ageSec: 1, startedAt: "", managerId: null, tty: false, killable, why: "" });
// test-only: the §6 classes the fixture rows would get
const ROWS = [row(300, "dashboard-leftover", 88, true), row(500, "claude-detached", 195, true), row(600, "manager", 50), row(700, "manager-child", 5)];

function harness(scan: () => Promise<RowsResult>, procs = async (_rows: PsRow[]) => ROWS) {
  let t = 1_000_000;
  const scanner = createMachineScanner({ scan, procs, now: () => t, ctx: () => CTX });
  return { scanner, advance: (ms: number) => { t += ms; } };
}
const counting = (result: RowsResult) => {
  const calls = { n: 0 };
  return { calls, scan: async () => { calls.n++; return result; } };
};

describe("createMachineScanner", () => {
  test("returns the documented shape", async () => {
    const { scan } = counting({ supported: true, rows: PS });
    const r = await harness(scan).scanner();
    expect(r).toEqual({
      supported: true,
      orphans: [expect.objectContaining({ pid: 300, kind: "dashboard", port: 5800, rssMb: 88 })],
      claude: { count: 1, rssMb: 195 },
      procs: ROWS,
      totals: { orphans: 1, orphanRssMb: 88, claudeRssMb: 245, managerRssMb: 55, leftoverRssMb: 283 },
      scannedAt: new Date(1_000_000).toISOString(),
    });
    expect("error" in r).toBe(false);
  });
  test("one ps listing feeds the §6 classifier; a classifier failure is reported, the orphans still show", async () => {
    let seen: number[] = [];
    const r = await harness(async () => ({ supported: true, rows: PS }), async (rows) => ((seen = rows.map((x) => x.pid)), ROWS)).scanner();
    expect(seen).toEqual([300, 500]);
    expect(r.procs).toHaveLength(4);
    const bad = await harness(async () => ({ supported: true, rows: PS }), async () => { throw new Error("state unreadable"); }).scanner();
    expect(bad).toMatchObject({ procs: [], error: "process classify: state unreadable", totals: { orphans: 1, leftoverRssMb: 0 } });
  });
  test("clear() drops the cache (after a kill)", async () => {
    const { calls, scan } = counting({ supported: true, rows: PS });
    const h = harness(scan);
    await h.scanner();
    h.scanner.clear();
    await h.scanner();
    expect(calls.n).toBe(2);
  });
  test("caches for MACHINE_CACHE_MS, then rescans", async () => {
    const { calls, scan } = counting({ supported: true, rows: PS });
    const h = harness(scan);
    await h.scanner();
    h.advance(MACHINE_CACHE_MS - 1);
    await h.scanner();
    expect(calls.n).toBe(1);
    h.advance(1);
    await h.scanner();
    expect(calls.n).toBe(2);
  });
  test("concurrent callers share one scan", async () => {
    const { calls, scan } = counting({ supported: true, rows: PS });
    const h = harness(scan);
    await Promise.all([h.scanner(), h.scanner(), h.scanner()]);
    expect(calls.n).toBe(1);
  });
  test("a clock that moves backwards rescans", async () => {
    const { calls, scan } = counting({ supported: true, rows: PS });
    const h = harness(scan);
    await h.scanner();
    h.advance(-5000);
    await h.scanner();
    expect(calls.n).toBe(2);
  });
  test("unsupported platform: supported false and nothing listed", async () => {
    const r = await harness(async () => ({ supported: false, rows: [] })).scanner();
    expect(r).toMatchObject({ supported: false, orphans: [], claude: { count: 0, rssMb: 0 }, totals: { orphans: 0, orphanRssMb: 0 } });
  });
  test("a failed scan reports its error with context", async () => {
    const r = await harness(async () => ({ supported: true, rows: [], error: "process scan: ps failed, exit 1: boom" })).scanner();
    expect(r.error).toContain("process scan");
    expect(r.orphans).toEqual([]);
  });
});

describe("GET /api/machine/processes", () => {
  const db = new Database(":memory:");
  const req = (init: RequestInit = {}, host = `127.0.0.1:${PORT}`) => handleRequest(new Request(`${BASE}/api/machine/processes`, { ...init, headers: { host } }), db, PORT)!;

  test("serves the scan read-only, uncached by the browser", async () => {
    const res = await req();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as MachineResponse;
    expect(typeof body.supported).toBe("boolean");
    expect(Array.isArray(body.orphans)).toBe(true);
    expect(body.totals.orphans).toBe(body.orphans.filter((o) => o.status === "leftover").length);
    expect(Number.isNaN(Date.parse(body.scannedAt))).toBe(false);
  });
  test("applies the Host allowlist", async () => {
    expect((await req({}, "evil.example:5757")).status).toBe(403);
  });
  test("rejects writes with 405", async () => {
    expect((await req({ method: "POST" })).status).toBe(405);
    expect((await req({ method: "DELETE" })).status).toBe(405);
  });
});
