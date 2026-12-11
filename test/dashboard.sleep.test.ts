import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { finalizeSleepTick, syncTick } from "../src/commands/dashboard.command.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy, sleepOn } from "../src/policy/policy.apply.ts";
import { setOverrides, setProtect } from "../src/policy/policy.service.ts";
import { disablePolicy } from "./policy.eval.fixture.ts";
import { appendReport, REPORT_READ_MAX } from "../src/policy/sleep.store.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { sleepView } from "../src/server/policy.sleep.api.ts";
import type { PolicyResponse, PolicyWriteResult, SleepReport } from "../src/server/policy.types.ts";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { SLEEP_NO_END } from "../src/policy/policy.sleep.constants.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const HOUR = 3_600_000;
const READ_ONLY_ERROR = "dashboard is read-only (started with --read-only)";
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
let db: Database;
let cwd: string;
let repo: string;

const settingsFile = () => join(ctx.claude, "settings.json");
const text = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "none");
const state = () => [text(configPath()), text(settingsFile())];
const call = (req: Request, session = RW) => handleRequest(req, db, PORT, undefined, session) as Promise<Response>;
const get = async <T = PolicyResponse>(path = "/api/policy", session = RW) => {
  const res = await call(new Request(BASE + path), session);
  return { res, body: (await res.json()) as T };
};
type Over = { headers?: Record<string, string>; session?: WriteSession; match?: string | null };
async function send(method: string, body?: unknown, over: Over = {}) {
  const headers: Record<string, string> = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers };
  const match = over.match === undefined ? (await get()).body.etag : over.match;
  if (match !== null) headers["if-match"] = match;
  const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
  return call(new Request(`${BASE}/api/policy/sleep`, init), over.session ?? RW);
}
const put = (body: unknown = { until: ahead(2 * HOUR), confirm: true }, over: Over = {}) => send("PUT", body, over);
const error = async (res: Response) => ((await res.json()) as { error: string }).error;
const seed = (ts: string, rule: string, i: number) =>
  db.run("INSERT INTO policy_decisions (line_hash, ts, role, tool, decision, rule) VALUES (?, ?, 'main', 'Bash', 'deny', ?)", [`h${i}-${ts}`, ts, rule]);

beforeEach(async () => {
  cwd = process.cwd();
  db = openDb();
  mkdirSync(join(ctx.home, "repo", ".git"), { recursive: true });
  repo = realpathSync(join(ctx.home, "repo"));
  process.chdir(repo); // PUT uses the dashboard's git root
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setProtect(c, "ask"));
});
afterEach(() => {
  process.chdir(cwd);
  db.close();
});

describe("PUT /api/policy/sleep", () => {
  test("200 with scope managers (the default) starts sleep and leaves the settings file alone", async () => {
    const before = text(settingsFile());
    const res = await put({ until: ahead(2 * HOUR), confirm: true, projectDir: repo });
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.sleep).toMatchObject({ state: "asleep", projectDir: repo });
    expect(r.policy.config!.sleep!.scope).toBe("managers");
    expect(text(settingsFile())).toBe(before);
  });

  test("200 with scope all starts sleep in the git root: the key lands, GET shows asleep", async () => {
    const res = await put({ until: ahead(2 * HOUR), maxContinues: 3, scope: "all", confirm: true, projectDir: repo });
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.sleep).toMatchObject({ state: "asleep", projectDir: repo, maxContinues: 3, sessions: [] });
    expect(r.etag).toBe((await get()).body.etag);
    expect(r.changes.some((c) => c.list === "permissions.denyInsteadOfPrompting")).toBe(true);
    expect(JSON.parse(text(settingsFile())).permissions.denyInsteadOfPrompting).toBe(true);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("without a projectDir sleep starts in the home folder, never the dashboard's own working folder", async () => {
    const res = await put({ until: ahead(2 * HOUR), confirm: true });
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.sleep!.projectDir).toBe(realpathSync(ctx.home));
    expect(r.policy.sleep!.projectDir).not.toBe(repo);
  });

  test("400 for a projectDir that is missing, relative or not a string; nothing is written", async () => {
    const before = state();
    for (const projectDir of [join(ctx.home, "nope"), "relative/dir", 7]) {
      const res = await put({ until: ahead(2 * HOUR), confirm: true, projectDir });
      expect([String(projectDir), res.status]).toEqual([String(projectDir), 400]);
    }
    expect(state()).toEqual(before);
  });

  test("accepts until \"off\" (no end) and for \"3d\", with no upper cap", async () => {
    const res = await put({ until: "off", projectDir: repo });
    expect(res.status).toBe(200);
    expect(((await res.json()) as PolicyWriteResult).policy.sleep).toMatchObject({ state: "asleep", until: SLEEP_NO_END });
    expect((await send("DELETE")).status).toBe(200);
    const far = await put({ for: "3d", projectDir: repo });
    expect(far.status).toBe(200);
    const until = Date.parse(((await far.json()) as PolicyWriteResult).policy.sleep!.until);
    expect(Math.abs(until - Date.now() - 3 * 24 * HOUR)).toBeLessThan(60_000);
  });

  test("400 on a bad body; nothing is written", async () => {
    const before = state();
    for (const body of [
      { until: "25:00", confirm: true }, { for: "soon", confirm: true }, { for: 3, confirm: true }, { until: "off", for: "8h" }, [], "x",
      { confirm: true, extra: 1 }, { confirm: true, until: 7 }, { confirm: true, maxContinues: "3" },
      { confirm: true, maxContinues: 1.5 }, { confirm: true, maxContinues: 51 }, { confirm: true, scope: "everyone" },
    ]) expect([JSON.stringify(body), (await put(body)).status]).toEqual([JSON.stringify(body), 400]);
    expect(state()).toEqual(before);
  });

  test("409 preconditions: already asleep, policy disabled; protection off is allowed; messages come from the service", async () => {
    expect((await put()).status).toBe(200);
    expect((await put()).status).toBe(200); // an end time while asleep extends it
    const again = await put({ confirm: true });
    expect(again.status).toBe(409);
    expect(await error(again)).toContain("sleep mode is already on until");
    await send("DELETE");

    await applyPolicy((c) => setProtect(c, "off"));
    expect((await put()).status).toBe(200);
    await send("DELETE");

    await applyPolicy((c) => disablePolicy(c));
    const before = state();
    const off = await put();
    expect(off.status).toBe(409);
    expect(await error(off)).toContain("not set up yet");
    expect(state()).toEqual(before);
  });

  test("with scope all a project-scope policy sleeps at user scope, and wake puts it back", async () => {
    const overrides = { coder: { shell: "allow" as const } };
    await install(resolveTarget("project", repo), await loadConfig());
    await applyPolicy((c) => setOverrides({ ...c, policy: { enabled: true, protect: "ask", scope: "project", projectDir: repo, overrides: {} } }, overrides));
    const awake = (await loadConfig()).policy!;
    expect((await put({ until: ahead(2 * HOUR), scope: "all", confirm: true })).status).toBe(200);
    const asleep = (await loadConfig()).policy!;
    expect(asleep).toMatchObject({ scope: "user", overrides, sleep: { restore: { scope: { projectDir: repo } } } });
    expect(asleep.projectDir).toBeUndefined();
    expect(JSON.parse(text(settingsFile())).permissions.denyInsteadOfPrompting).toBe(true);
    expect((await send("DELETE")).status).toBe(200);
    const { lastSleep, ...back } = (await loadConfig()).policy!;
    expect(back).toEqual(awake);
    expect(lastSleep!.restore).toBeUndefined();
  });

  test("428 without If-Match, 412 with a stale one; fix is an unknown field", async () => {
    const before = state();
    expect((await put(undefined, { match: null })).status).toBe(428);
    expect((await put(undefined, { match: "0".repeat(64) })).status).toBe(412);
    expect((await put({ fix: true, confirm: true })).status).toBe(400);
    expect(state()).toEqual(before);
    expect((await send("DELETE", undefined, { match: null })).status).toBe(428);
    expect(state()).toEqual(before);
  });

  test("CSRF set and read-only: 403/415, nothing written", async () => {
    const before = state();
    const cases: [Over, number][] = [
      [{ headers: { "x-cm-token": "" } }, 403],
      [{ headers: { "x-cm-token": "u".repeat(64) } }, 403],
      [{ headers: { origin: "https://evil.example" } }, 403],
      [{ headers: { "sec-fetch-site": "cross-site" } }, 403],
      [{ headers: { host: "evil.example:5757" } }, 403],
      [{ headers: { "content-type": "text/plain" } }, 415],
    ];
    for (const [over, status] of cases) expect((await put(undefined, over)).status).toBe(status);
    for (const method of ["PUT", "DELETE"]) {
      const res = await send(method, method === "PUT" ? { confirm: true } : undefined, { session: RO });
      expect(res.status).toBe(403);
      expect(await error(res)).toBe(READ_ONLY_ERROR);
    }
    expect(state()).toEqual(before);
  });
});

describe("DELETE /api/policy/sleep", () => {
  test("409 when not asleep; 200 restores settings byte-identical and also ends an expired sleep", async () => {
    const res409 = await send("DELETE");
    expect(res409.status).toBe(409);
    expect(await error(res409)).toContain("sleep mode is not on");

    const awake = text(settingsFile());
    await put();
    const off = await send("DELETE");
    expect(off.status).toBe(200);
    expect(((await off.json()) as PolicyWriteResult).policy.sleep!.state).toBe("ended");
    expect(text(settingsFile())).toBe(awake);

    await sleepOn({ projectDir: repo, until: ahead(-HOUR) }, { now: new Date(Date.now() - 2 * HOUR) });
    expect((await get()).body.sleep!.state).toBe("expired");
    expect((await send("DELETE")).status).toBe(200);
    expect((await loadConfig()).policy!.lastSleep!.how).toBe("off");
    expect(text(settingsFile())).toBe(awake);
  });
});

describe("GET /api/policy sleep view", () => {
  test("asleep, expired and ended with counts from the audit window; null past 24 h", async () => {
    expect((await get()).body.sleep).toBeNull();
    const since = new Date(Date.now() - 2 * HOUR);
    await sleepOn({ projectDir: repo, until: ahead(HOUR), maxContinues: 4 }, { now: since });
    const at = (ms: number) => new Date(since.getTime() + ms).toISOString();
    const rules = ["to-manager:role:coder.push", "asleep:queued:owner-only:push", "asleep:queued:role:main.web", "sleep:continue", "asleep:ask-user", "asleep:role:main.edit"];
    rules.forEach((r, i) => seed(at(i * 1000), r, i));
    seed(at(-1000), "to-manager:role:coder.push", 99); // before since: not counted
    seed(at(7000), "role:coder.edit", 98); // an ordinary allow is not a manager decision
    appendReport(since.toISOString(), "sess-1", "hello");

    const counts = { decisions: 2, escalations: 1, queued: 2, continues: 1, managerDecisions: 0 };
    const asleep = (await get(undefined, RO)).body.sleep!;
    expect(asleep).toEqual({
      state: "asleep", since: since.toISOString(), until: asleep.until, projectDir: repo, maxContinues: 4, counts, sessions: ["sess-1"],
    });
    expect("endedAt" in asleep).toBe(false);
    expect(sleepView(db, (await loadConfig()).policy, new Date(Date.now() + 2 * HOUR))!.state).toBe("expired");

    await send("DELETE");
    seed(ahead(HOUR), "sleep:continue", 100); // after endedAt: not counted once ended
    const ended = (await get()).body.sleep!;
    expect(ended).toMatchObject({ state: "ended", counts, sessions: ["sess-1"] });
    expect(Date.parse(ended.endedAt!)).toBeGreaterThan(since.getTime());
    expect(sleepView(db, (await loadConfig()).policy, new Date(Date.parse(ended.endedAt!) + 24 * HOUR))).toBeNull();
  });
});

describe("GET /api/policy/sleep/report", () => {
  test("works read-only, filters by session, caps the total, 400/404 on bad input, no CORS", async () => {
    expect((await get("/api/policy/sleep/report")).res.status).toBe(404); // no sleep yet
    const since = new Date(Date.now() - HOUR);
    await sleepOn({ projectDir: repo, until: ahead(HOUR) }, { now: since });
    const iso = since.toISOString();
    const big = "x".repeat(64 * 1024);
    for (let i = 0; i < 4; i++) for (const s of ["a-1", "b_2"]) appendReport(iso, s, big);
    appendReport(iso, "c3", "tiny");

    const { res, body } = await get<SleepReport>("/api/policy/sleep/report", RO);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    // Newest first (mtime, then id), so the order of same-millisecond writes is not asserted.
    expect(body.sessions.map((s) => s.id).sort()).toEqual(["a-1", "b_2", "c3"]);
    expect(body.sessions.reduce((n, s) => n + Buffer.byteLength(s.text), 0)).toBeLessThanOrEqual(REPORT_READ_MAX);
    expect(Math.max(...body.sessions.map((s) => s.bytes))).toBeGreaterThan(4 * 64 * 1024);
    expect(body.sessions.some((s) => s.text === "")).toBe(true); // budget used up

    const one = await get<SleepReport>(`/api/policy/sleep/report?session=c3&since=${encodeURIComponent(iso)}`);
    expect(one.body.sessions).toHaveLength(1);
    expect(one.body.sessions[0]!.text).toContain("tiny");

    for (const q of ["session=..%2Fetc", "session=a%20b", `session=${"a".repeat(129)}`, "since=yesterday"]) {
      expect((await get(`/api/policy/sleep/report?${q}`)).res.status).toBe(400);
    }
    expect((await get("/api/policy/sleep/report?session=nope")).res.status).toBe(404);
    expect((await get<SleepReport>("/api/policy/sleep/report?since=2020-01-01T00:00:00Z")).body.sessions).toEqual([]);
  });
});

describe("dashboard auto-finalize", () => {
  test("after until: ends the sleep (how auto) and reverts the footprint; before until: no-op", async () => {
    const awake = text(settingsFile());
    const since = new Date(Date.now() - 2 * HOUR);
    await sleepOn({ projectDir: repo, until: ahead(HOUR) }, { now: since });
    const until = Date.parse((await loadConfig()).policy!.sleep!.until);
    const log = console.log;
    console.log = () => {};
    try {
      expect(await finalizeSleepTick(false, new Date(until - 1))).toBeNull();
      expect((await loadConfig()).policy!.sleep).toBeDefined();
      expect(await finalizeSleepTick(false, new Date(until))).toBeNull();
    } finally {
      console.log = log;
    }
    const policy = (await loadConfig()).policy!;
    expect(policy.sleep).toBeUndefined();
    expect(policy.lastSleep).toMatchObject({ how: "auto", endedAt: new Date(until).toISOString() });
    expect(text(settingsFile())).toBe(awake);
    expect(await finalizeSleepTick(false, new Date(until + HOUR))).toBeNull(); // nothing left to end
  });

  test("skipped read-only and without the dev opt-in; a failure is a warning, not a throw", async () => {
    await sleepOn({ projectDir: repo, until: ahead(-HOUR) }, { now: new Date(Date.now() - 2 * HOUR) });
    const before = state();
    expect(await finalizeSleepTick(true)).toBeNull();
    delete process.env.CLAUDE_MANAGER_DEV_POLICY; // source run, no opt-in: canApplyHook() is false
    expect(await finalizeSleepTick(false)).toBeNull();
    expect(state()).toEqual(before);
    process.env.CLAUDE_MANAGER_DEV_POLICY = "1";
    writeFileSync(settingsFile(), "{ not json");
    const warning = await finalizeSleepTick(false);
    expect(warning).toStartWith("finish sleep mode: ");
    expect((await loadConfig()).policy!.sleep).toBeDefined();
  });

  test("a throwing sync is recorded but the expired sleep is still finished", async () => {
    const awake = text(settingsFile());
    await sleepOn({ projectDir: repo, until: ahead(-HOUR) }, { now: new Date(Date.now() - 2 * HOUR) });
    const meta: SyncMeta = { synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: 1 };
    const [log, err] = [console.log, console.error];
    console.log = console.error = () => {};
    try {
      await syncTick(db, meta, false, async () => { throw new Error("disk gone"); });
    } finally {
      [console.log, console.error] = [log, err];
    }
    expect(meta.error).toBe("disk gone");
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
    expect((await loadConfig()).policy!.lastSleep!.how).toBe("auto");
    expect(text(settingsFile())).toBe(awake);
  });
});
