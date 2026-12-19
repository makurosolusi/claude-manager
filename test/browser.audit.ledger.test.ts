import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditBrowser, exitNote } from "../src/browser/browser.audit.ts";
import { readLedger } from "../src/browser/browser.ledger.ts";
import { historyDir } from "../src/browser/browser.paths.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { browserModule } from "../src/server/browser.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// test-only values
const BASE = "http://127.0.0.1:4567";
const T0 = Date.UTC(2026, 0, 10, 12, 0, 0);
const base = { decision: "allow" as const, profile: "admin", callerId: "abcdef123456" };

const put = (verb: string, over: Partial<Parameters<typeof auditBrowser>[0]> = {}, at = T0) =>
  auditBrowser({ ...base, verb, session: "b-aaaa-1", agent: "writer", target: "example.com/login", ...over }, new Date(at));

async function get(path: string) {
  const res = await browserModule.read(undefined as never, new URL(`${BASE}${path}`));
  return { status: res!.status, body: (await res!.json()) as any };
}

describe("ledger rows", () => {
  test("a row has time, agent, session, profile, host+path, verb and result", async () => {
    put("click");
    const { rows } = await readLedger({});
    expect(rows).toEqual([{ ts: T0, session: "b-aaaa-1", agent: "writer", profile: "admin", target: "example.com/login", verb: "click", decision: "allow", result: "ok" }]);
  });

  test("a failed verb is an error with the exit code only; a refused one is denied", async () => {
    put("click", { result: "error", note: exitNote(3) }, T0 + 1);
    put("fill", { decision: "deny", note: "paused" }, T0 + 2);
    const { rows } = await readLedger({});
    expect(rows.map((r) => [r.verb, r.result, r.reason])).toEqual([["fill", "denied", "paused"], ["click", "error", "exit-3"]]);
  });

  test("a call refused as a loop is a deny row with reason loop", async () => {
    put("screenshot", { decision: "deny", note: "loop" }, T0 + 3);
    const { rows } = await readLedger({});
    expect(rows[0]).toMatchObject({ verb: "screenshot", decision: "deny", result: "denied", reason: "loop" });
  });

  test("typed text, secrets and URL queries appear in neither the ledger nor the audit line", () => {
    put("fill hunter2 --password", { target: "https://example.com/pay?token=SECRET123&q=hunter2#frag", note: "my secret text" });
    put("type", { target: "example.com/a?card=4111111111111111" });
    const files = readdirSync(historyDir(), { recursive: true }).map(String).filter((f) => f.endsWith(".jsonl"));
    const text = [...files.map((f) => readFileSync(join(historyDir(), f), "utf8")), readFileSync(policyAuditFilePath(), "utf8")].join("\n");
    for (const s of ["hunter2", "SECRET123", "4111", "frag", "my secret text", "token="]) expect(text).not.toContain(s);
    expect(text).toContain("example.com/pay");
  });

  test("a call with no session is kept in the no-session folder", async () => {
    put("click", { session: "", decision: "deny", note: "paused" });
    expect((await readLedger({})).rows).toHaveLength(1);
    expect(readdirSync(historyDir())).toEqual(["_none"]);
  });
});

describe("GET /api/browser/ledger", () => {
  const seed = () => {
    for (let i = 0; i < 5; i++) put("click", { session: "b-aaaa-1", agent: "writer", profile: "admin" }, T0 + i * 1000);
    put("open", { session: "b-bbbb-2", agent: "tester", profile: "demo" }, T0 + 10_000);
    put("open", { session: "b-bbbb-2", agent: "tester", profile: "demo" }, T0 + 20_000);
  };

  test("rows of the same millisecond come newest first by the order they were written", async () => {
    put("open", {}, T0);
    put("wait", {}, T0);
    put("close", {}, T0);
    const { rows } = await readLedger({});
    expect(rows.map((r) => r.verb)).toEqual(["close", "wait", "open"]);
  });

  test("is newest first and paginated with a total", async () => {
    seed();
    const first = await get("/api/browser/ledger?limit=3");
    expect(first.body).toMatchObject({ total: 7, limit: 3, offset: 0 });
    expect(first.body.rows.map((r: any) => r.ts)).toEqual([T0 + 20_000, T0 + 10_000, T0 + 4000]);
    const next = await get("/api/browser/ledger?limit=3&offset=3");
    expect(next.body.rows.map((r: any) => r.ts)).toEqual([T0 + 3000, T0 + 2000, T0 + 1000]);
    expect((await get("/api/browser/ledger?limit=3&offset=6")).body.rows).toHaveLength(1);
  });

  test("filters by agent, profile, session and date", async () => {
    seed();
    expect((await get("/api/browser/ledger?agent=tester")).body.total).toBe(2);
    expect((await get("/api/browser/ledger?profile=admin")).body.total).toBe(5);
    expect((await get("/api/browser/ledger?session=b-bbbb-2")).body.total).toBe(2);
    expect((await get(`/api/browser/ledger?from=${T0 + 2000}&to=${T0 + 10_000}`)).body.total).toBe(4);
    expect((await get("/api/browser/ledger?from=2026-01-10T12:00:15Z")).body.total).toBe(1);
    expect((await get("/api/browser/ledger?agent=writer&profile=demo")).body.total).toBe(0);
  });

  test("a bad filter or page value is a 400, and a session name cannot name a path", async () => {
    expect((await get("/api/browser/ledger?limit=abc")).status).toBe(400);
    expect((await get("/api/browser/ledger?from=yesterday-ish")).status).toBe(400);
    expect((await get("/api/browser/ledger?session=../../x")).status).toBe(400);
  });

  test("no history yet is an empty page", async () => {
    expect((await get("/api/browser/ledger")).body).toMatchObject({ rows: [], total: 0 });
  });
});
