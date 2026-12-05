import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError, type ErrorReason } from "../src/cli.error.ts";
import { previewCleanup, runCleanup } from "../src/machine/cleanup.service.ts";
import { trash } from "../src/machine/trash.store.ts";
import { usageJob } from "../src/machine/usage.job.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { makeMachineModule, type MachineDeps } from "../src/server/machine.api.ts";
import type { MachineScanner } from "../src/server/machine.scanner.ts";
import type { KillResult } from "../src/server/machine.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";
import { slash } from "./test.platform.ts";

const home = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const WRITABLE: WriteSession = { token: TOKEN, readOnly: false };
const db = new Database(":memory:");
db.run("CREATE TABLE sessions (project_cwd TEXT, last_ts TEXT)"); // test-only: the columns knownProjects reads
const EMPTY_TRASH = { batches: [], totalBytes: 0, retentionDays: 7 };
const WRITES: [string, string, unknown][] = [
  ["POST", "/scan", {}],
  ["POST", "/cleanup/preview", { item: "debug-logs" }],
  ["POST", "/cleanup/run", { planId: "p1", confirm: true }],
  ["POST", "/trash/restore", { batch: "b1" }],
  ["DELETE", "/trash", { batch: "all", confirm: true }],
  ["POST", "/kill", { targets: [{ pid: 4242, startedAt: "2026-11-29T00:00:00.000Z" }], confirm: true }],
];

/** Fakes that record every call; nothing is scanned, moved or signalled. */
function fakes(over: Partial<MachineDeps> = {}) {
  const calls: unknown[][] = [];
  const starts: number[] = []; // one entry per usage.start(): the post-write rescans, kept out of `calls`
  const rec = <T>(name: string, out: T) => async (...args: unknown[]) => (calls.push([name, ...args]), out);
  const processes = Object.assign(rec("processes", { procs: [] }), { clear: () => void calls.push(["clear"]) }) as unknown as MachineScanner;
  const deps: MachineDeps = {
    system: rec("system", { cpus: 1 }) as never,
    processes,
    usage: { view: () => (calls.push(["view"]), { status: "idle" }) as never, start: () => (starts.push(1), { status: "scanning" }) as never },
    trash: { view: rec("trash.view", EMPTY_TRASH), restore: rec("restore", { ...EMPTY_TRASH, restored: 0, kept: 0, skipped: [] }), empty: rec("empty", EMPTY_TRASH) },
    preview: rec("preview", { planId: "p1" }) as never,
    run: rec("run", { batch: "b1" }) as never,
    kill: rec("kill", [{ pid: 4242, outcome: "stopped", message: "ok" }]) as never,
    ...over,
  };
  return { calls, starts, mod: makeMachineModule(deps) };
}

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h = { origin: BASE, "content-type": "application/json", "x-cm-token": TOKEN, ...headers };
  return new Request(`${BASE}/api/machine${path}`, { method, headers: h, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const send = (mod: ReturnType<typeof fakes>["mod"], method: string, path: string, body?: unknown, session = WRITABLE) =>
  method === "GET" ? Promise.resolve(mod.read(db, new URL(`${BASE}/api/machine${path}`))!) : mod.write(req(method, path, body), db, `/api/machine${path}`, session, PORT);

describe("write guard", () => {
  test("every write route is a write route and answers 403 without the token", async () => {
    const { calls, mod } = fakes();
    for (const [m, p, body] of WRITES) {
      expect([m, p, mod.isWrite(m, `/api/machine${p}`)]).toEqual([m, p, true]);
      const r = await mod.write(req(m, p, body, { "x-cm-token": "" }), db, `/api/machine${p}`, WRITABLE, PORT);
      expect([m, p, r.status]).toEqual([m, p, 403]);
    }
    expect(calls).toEqual([]);
  });
  test("every write route answers 403 in read-only mode", async () => {
    const { calls, mod } = fakes();
    for (const [m, p, body] of WRITES) expect([m, p, (await send(mod, m, p, body, { token: null, readOnly: true })).status]).toEqual([m, p, 403]);
    expect(calls).toEqual([]);
  });
  test("the real module behind the dashboard refuses tokenless and read-only writes", async () => {
    for (const [m, p, body] of WRITES) {
      const r = (session: WriteSession) => handleRequest(req(m, p, body, { host: `127.0.0.1:${PORT}`, "x-cm-token": "nope" }), db, PORT, undefined, session)!;
      expect([m, p, (await r(WRITABLE)).status, (await r({ token: null, readOnly: true })).status]).toEqual([m, p, 403, 403]);
    }
  });
  test("reads are not write routes and work in read-only mode", async () => {
    const { mod } = fakes();
    for (const p of ["/system", "/processes", "/usage", "/trash"]) {
      expect(mod.isWrite("GET", `/api/machine${p}`)).toBe(false);
      expect([p, (await send(mod, "GET", p)).status]).toEqual([p, 200]);
    }
    expect((await send(mod, "GET", "/nope")).status).toBe(404);
    expect(mod.isWrite("POST", "/api/machine/processes")).toBe(false);
  });
});

describe("bodies", () => {
  test("an unknown item or a bad olderThanDays is 400", async () => {
    const { calls, mod } = fakes();
    for (const body of [{ item: "../../etc" }, { item: "constructor" }, {}, { item: "plans", olderThanDays: "7" }]) {
      expect((await send(mod, "POST", "/cleanup/preview", body)).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });
  test("a path in the body is ignored: only ids reach the services", async () => {
    const { calls, mod } = fakes();
    await send(mod, "POST", "/cleanup/preview", { item: "debug-logs", path: "/etc", root: "/", olderThanDays: 3 });
    await send(mod, "POST", "/trash/restore", { batch: "b1", path: "/etc/passwd", to: "/tmp" });
    await send(mod, "DELETE", "/trash", { batch: "b2", path: "/", confirm: true });
    await send(mod, "POST", "/cleanup/run", { planId: "p1", path: "/", confirm: true });
    const ids = calls.map((c) => c.filter((a) => typeof a !== "object")); // drops the { projects } context
    expect(ids).toEqual([["preview", "debug-logs", 3], ["restore", "b1"], ["empty", "b2"], ["run", "p1"]]);
  });
  test("preview and run get the project list from the route's db", async () => {
    const proj = join(home.home, "proj");
    mkdirSync(proj, { recursive: true });
    const own = new Database(":memory:");
    own.run("CREATE TABLE sessions (project_cwd TEXT, last_ts TEXT)");
    own.run("INSERT INTO sessions VALUES (?, ?)", [proj, "2026-11-29T00:00:00Z"]);
    const { calls, mod } = fakes();
    for (const [p, body] of [["/cleanup/preview", { item: "plans" }], ["/cleanup/run", { planId: "p1", confirm: true }]] as const)
      expect((await mod.write(req("POST", p, body), own, `/api/machine${p}`, WRITABLE, PORT)).status).toBe(200);
    for (const c of calls) {
      const ctx = c.at(-1) as { projects: () => { cwd: string }[] };
      expect(ctx.projects().map((x) => x.cwd)).toEqual([proj]);
    }
    expect(calls).toHaveLength(2);
    own.close();
  });
  test("confirm is required for run, kill and empty", async () => {
    const { calls, mod } = fakes();
    expect((await send(mod, "POST", "/cleanup/run", { planId: "p1" })).status).toBe(400);
    expect((await send(mod, "POST", "/kill", { targets: [{ pid: 4242, startedAt: "2026-11-29T00:00:00Z" }], confirm: "yes" })).status).toBe(400);
    expect((await send(mod, "DELETE", "/trash", { batch: "all" })).status).toBe(400);
    expect(calls).toEqual([]);
  });
  test("kill targets are validated: 1-50, pid > 1, an ISO startedAt", async () => {
    const { calls, mod } = fakes();
    const t = (pid: unknown, startedAt: unknown = "2026-11-29T00:00:00Z") => ({ pid, startedAt });
    for (const targets of [[], Array.from({ length: 51 }, (_, i) => t(100 + i)), [t(1)], [t(0)], [t(-5)], [t("42")], [t(42, "yesterday")]]) {
      expect((await send(mod, "POST", "/kill", { targets, confirm: true })).status).toBe(400);
    }
    expect(calls).toEqual([]);
    const ok = await send(mod, "POST", "/kill", { targets: [t(4242)], confirm: true });
    expect(ok.status).toBe(200);
    expect(calls).toEqual([["kill", [{ pid: 4242, startedAt: "2026-11-29T00:00:00Z" }]], ["clear"]]);
  });
  test("a run, restore and empty each start a rescan so disk numbers refresh; a failed run does not", async () => {
    const { starts, mod } = fakes();
    await send(mod, "POST", "/cleanup/run", { planId: "p1", confirm: true });
    await send(mod, "POST", "/trash/restore", { batch: "b1" });
    await send(mod, "DELETE", "/trash", { batch: "all", confirm: true });
    expect(starts).toHaveLength(3);
    const bad = fakes({ run: async () => { throw new CliError("expired", 1, "gone"); } });
    expect((await send(bad.mod, "POST", "/cleanup/run", { planId: "p1", confirm: true })).status).toBe(410);
    expect(bad.starts).toHaveLength(0);
  });
  test("DELETE /trash reads its own body: all, or one batch", async () => {
    const { calls, mod } = fakes();
    expect((await send(mod, "DELETE", "/trash", { batch: "all", confirm: true })).status).toBe(200);
    expect((await send(mod, "DELETE", "/trash", { batch: 7, confirm: true })).status).toBe(400);
    expect(calls).toEqual([["empty", "all"]]);
  });
});

describe("status codes", () => {
  const throwing = (err: unknown) => fakes({ run: async () => { throw err; } }).mod;
  test.each([["invalid", 400], ["not_found", 404], ["conflict", 409], ["gone", 410], ["locked", 423], ["server", 500]] as [ErrorReason, number][])(
    "CliError %s answers %d",
    async (reason, status) => {
      const r = await send(throwing(new CliError(`because ${reason}`, 1, reason)), "POST", "/cleanup/run", { planId: "p1", confirm: true });
      expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([status, `because ${reason}`]);
    },
  );
  test("a raw EXDEV is 409 with the cross-device message; another error is 500 with HOME masked", async () => {
    const exdev = Object.assign(new Error("rename failed"), { code: "EXDEV" });
    const a = await send(throwing(exdev), "POST", "/cleanup/run", { planId: "p1", confirm: true });
    expect([a.status, await a.json()]).toEqual([409, { error: "trash is on another disk; nothing was moved" }]);
    const b = await send(throwing(new Error(`EACCES ${home.home}/.claude/debug/x`)), "POST", "/cleanup/run", { planId: "p1", confirm: true });
    const text = await b.text();
    expect(b.status).toBe(500);
    expect(text).toContain("~/.claude/debug/x");
    expect(text).not.toContain(home.home);
  });
  test("kill: all refused 409, all not running 404, mixed 200 with per-pid outcomes", async () => {
    const answer = (out: KillResult[]) => fakes({ kill: async () => out }).mod;
    const body = { targets: [{ pid: 4242, startedAt: "2026-11-29T00:00:00Z" }, { pid: 4243, startedAt: "2026-11-29T00:00:00Z" }], confirm: true };
    const refused: KillResult = { pid: 4242, outcome: "refused", message: "pid 4242 is interactive" };
    const gone: KillResult = { pid: 4243, outcome: "gone", message: "pid 4243 is not running" };
    expect((await send(answer([refused, { ...refused, pid: 4243 }]), "POST", "/kill", body)).status).toBe(409);
    expect((await send(answer([{ ...gone, pid: 4242 }, gone]), "POST", "/kill", body)).status).toBe(404);
    const mixed = await send(answer([refused, gone]), "POST", "/kill", body);
    expect([mixed.status, await mixed.json()]).toEqual([200, [refused, gone]]);
  });
});

describe("no absolute HOME in answers (real services, temp HOME)", () => {
  test("GET /trash, /usage and a real debug-logs preview show `~` paths only", async () => {
    usageJob.reset();
    const debug = join(home.claude, "debug");
    mkdirSync(debug, { recursive: true });
    const log = join(debug, "old.txt");
    writeFileSync(log, "x".repeat(2048));
    const old = new Date(Date.now() - 3 * 86_400_000);
    utimesSync(log, old, old);
    const { mod } = fakes({ trash, usage: usageJob, preview: previewCleanup, run: runCleanup });
    const texts: string[] = [];
    for (const p of ["/trash", "/usage"]) texts.push(await (await send(mod, "GET", p)).text());
    await usageJob.idle();
    texts.push(await (await send(mod, "GET", "/usage")).text());
    const preview = await send(mod, "POST", "/cleanup/preview", { item: "debug-logs" });
    expect(preview.status).toBe(200);
    const pv = (await preview.clone().json()) as { count: number; sample: string[] };
    expect({ ...pv, sample: pv.sample.map(slash) }).toMatchObject({ count: 1, sample: ["~/.claude/debug/old.txt"] });
    texts.push(await preview.text());
    for (const t of texts) for (const h of new Set([home.home, realpathSync(home.home)])) expect(t).not.toContain(h);
    usageJob.reset();
  }, 30_000);
});
