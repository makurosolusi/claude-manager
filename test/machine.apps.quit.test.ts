import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PENDING_MS, QUIT_WAIT_MS, quitApp, resetPendingQuits, type QuitOpts } from "../src/machine/apps.quit.ts";
import type { PsRow } from "../src/machine/process.scan.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { markActor } from "../src/server/access.guard.ts";
import { extendQuitIdle, makeAppsModule, QUIT_IDLE_S } from "../src/server/apps.api.ts";
import type { AppQuitTarget } from "../src/server/machine.types.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// test-only: fake lsappinfo text, fake ps rows and a recording signal; no real process is ever signalled and no app is opened.
useTempHome();
const NOW = 1_800_000_000_000;
const AGE = 36_000;
const block = (n: number, name: string, asn: string, id: string, path: string, pid: number) =>
  ` ${n}) "${name}" ASN:${asn}:\n    bundleID="${id}"\n    bundle path="/Applications/${path}.app"\n    executable path="/Applications/${path}.app/Contents/MacOS/${name}"\n    pid = ${pid} type="Foreground" flavor=3\n`;
const LIST = [
  block(1, "Foo", "0x0-0x100", "com.example.foo", "Foo", 700), block(2, "Front", "0x0-0x101", "com.example.front", "Front", 701),
  block(3, "Chrome Remote Desktop", "0x0-0x102", "com.google.chromeremotedesktop", "Chrome Remote Desktop", 702),
  block(4, "Claude", "0x0-0x103", "com.anthropic.claudefordesktop", "Claude", 703), block(5, "Shelly", "0x0-0x104", "com.example.shelly", "Shelly", 704),
].join("\n");
const ps = (pid: number, command: string, over: Partial<PsRow> = {}): PsRow => ({ pid, ppid: 1, uid: 501, ageSec: AGE, rssKb: 100, cpu: 0, stat: "S", tty: "??", command, ...over });
const ROWS: PsRow[] = [
  ps(700, "/Applications/Foo.app/Contents/MacOS/Foo"), ps(701, "/Applications/Front.app/Contents/MacOS/Front"), ps(702, "/Applications/Chrome Remote Desktop.app/Contents/MacOS/Chrome Remote Desktop"),
  ps(703, "/Applications/Claude.app/Contents/MacOS/Claude"), ps(704, "/Applications/Shelly.app/Contents/MacOS/Shelly"), ps(705, "-zsh", { ppid: 704, tty: "ttys001" }),
];
const target = (over: Partial<AppQuitTarget> = {}): AppQuitTarget => ({ asn: "0x0-0x100", pid: 700, startedAt: new Date(NOW - AGE * 1000).toISOString(), bundleId: "com.example.foo", mode: "quit", confirm: true, ...over });

interface Rig { signals: [number, string][]; ran: string[][]; opts: QuitOpts; state: { list: string; rows: PsRow[] }; advance: (ms: number) => void }
function rig(over: Partial<QuitOpts> = {}): Rig {
  const signals: [number, string][] = [];
  const ran: string[][] = [];
  const state = { list: LIST, rows: ROWS };
  const run = async (argv: string[]) => { ran.push(argv); return argv.join(" ") === "lsappinfo list" ? state.list : argv.join(" ") === "lsappinfo front" ? `ASN:0x0-0x101:\n` : ""; };
  let clock = NOW; // the fake sleep moves it, so a quit's ten seconds really pass
  const rows = async () => ({ supported: true, rows: state.rows.map((x) => ({ ...x, ageSec: x.ageSec + (clock - NOW) / 1000 })) });
  const opts: QuitOpts = { run, rows, signal: (pid, sig) => { signals.push([pid, sig]); }, sleep: async (ms) => { clock += ms; }, now: () => clock, platform: "darwin", selfPids: [1], ...over };
  return { signals, ran, opts, state, advance: (ms) => { clock += ms; } };
}
const audit = () => readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { rule: string; role: string; decision: string; detail: { command: string } });

beforeEach(() => resetPendingQuits());

describe("quit", () => {
  test("SIGTERM goes to the one positive pid, and an app that left is reported quit", async () => {
    const r = rig();
    r.opts.sleep = async () => { r.state.rows = ROWS.filter((x) => x.pid !== 700); };
    const res = await quitApp(target(), r.opts);
    expect(res.outcome).toBe("quit");
    expect(r.signals).toEqual([[700, "SIGTERM"]]);
  });

  test("an app that ignores the quit is still-running; force needs that, plus a second confirmation", async () => {
    const r = rig();
    expect((await quitApp(target({ mode: "force", confirmForce: true }), r.opts)).outcome).toBe("refused");
    expect((await quitApp(target(), r.opts)).outcome).toBe("still-running");
    expect((await quitApp(target({ mode: "force" }), r.opts)).message).toMatch(/second confirmation/);
    expect(r.signals).toEqual([[700, "SIGTERM"]]);
    expect((await quitApp(target({ mode: "force", confirmForce: true }), r.opts)).outcome).toBe("killed");
    expect(r.signals).toEqual([[700, "SIGTERM"], [700, "SIGKILL"]]);
    expect((await quitApp(target({ mode: "force", confirmForce: true }), r.opts)).outcome).toBe("refused");
  });

  test("force is refused when the ignored quit is too fresh or too old", async () => {
    const r = rig({ sleep: async () => undefined }); // the app never got its ten seconds
    await quitApp(target(), r.opts);
    expect((await quitApp(target({ mode: "force", confirmForce: true }), r.opts)).outcome).toBe("refused");
    const old = rig();
    await quitApp(target(), old.opts);
    old.advance(PENDING_MS);
    expect((await quitApp(target({ mode: "force", confirmForce: true }), old.opts)).outcome).toBe("refused");
    expect([...r.signals, ...old.signals]).toEqual([[700, "SIGTERM"], [700, "SIGTERM"]]);
  });

  test("refuses when anything about the app changed: pid reuse, program, bundle id, asn", async () => {
    const r = rig();
    expect((await quitApp(target({ startedAt: new Date(NOW - 5000).toISOString() }), r.opts)).message).toMatch(/another time/);
    expect((await quitApp(target({ bundleId: "com.example.other" }), r.opts)).outcome).toBe("refused");
    expect((await quitApp(target({ asn: "0x0-0x999" }), r.opts)).outcome).toBe("refused");
    r.state.rows = ROWS.map((x) => (x.pid === 700 ? { ...x, command: "/usr/bin/other" } : x));
    expect((await quitApp(target(), r.opts)).message).toMatch(/program behind that pid/);
    expect(r.signals).toEqual([]);
  });

  test("never signals a protected app: remote access, the Claude app, the front app, a terminal host", async () => {
    const r = rig();
    const cases: [number, string, string][] = [[702, "0x0-0x102", "com.google.chromeremotedesktop"], [703, "0x0-0x103", "com.anthropic.claudefordesktop"], [701, "0x0-0x101", "com.example.front"], [704, "0x0-0x104", "com.example.shelly"]];
    for (const [pid, asn, bundleId] of cases) {
      for (const mode of ["quit", "force"] as const) expect((await quitApp(target({ pid, asn, bundleId, mode, confirmForce: true }), r.opts)).message).toMatch(/protected/);
    }
    expect(r.signals).toEqual([]);
  });

  test("pid 1, our own pid, a bad mode, no confirm, and other platforms are refused before any scan", async () => {
    const r = rig();
    for (const t of [target({ pid: 1 }), target({ pid: process.pid }), target({ pid: -5 }), target({ mode: "kill" as never }), target({ confirm: false as never })]) {
      expect((await quitApp(t, r.opts)).outcome).toBe("refused");
    }
    expect((await quitApp(target(), { ...r.opts, platform: "linux" })).message).toMatch(/macOS only/);
    expect(r.signals).toEqual([]);
    expect(r.ran).toEqual([]);
  });

  test("show runs open -b as an argument list and signals nothing", async () => {
    const r = rig();
    expect((await quitApp(target({ mode: "show" }), r.opts)).outcome).toBe("shown");
    expect(r.ran.at(-1)).toEqual(["open", "-b", "com.example.foo"]);
    expect(r.signals).toEqual([]);
  });

  test("a pid that exited before the signal is gone, not an error", async () => {
    const r = rig({ signal: () => { throw Object.assign(new Error("no such process"), { code: "ESRCH" }); } });
    expect((await quitApp(target(), r.opts)).outcome).toBe("gone");
  });

  test("every attempt is audited as the owner, refusals included, with ids only", async () => {
    const r = rig();
    await quitApp(target(), r.opts);
    await quitApp(target({ pid: 702, asn: "0x0-0x102", bundleId: "com.google.chromeremotedesktop" }), r.opts);
    const lines = audit();
    expect(lines.map((l) => [l.rule, l.role, l.decision])).toEqual([["app-quit:quit", "owner", "allow"], ["app-quit:quit", "owner", "deny"]]);
    expect(lines.map((l) => l.detail.command)).toEqual(["com.example.foo pid 700 still-running", "com.google.chromeremotedesktop pid 702 refused"]);
  });
});

describe("POST /api/machine/apps/quit", () => {
  const body = { asn: "0x0-0x100", pid: 700, startedAt: target().startedAt, bundleId: "com.example.foo", mode: "show", confirm: true };
  const post = (r: Rig, b: unknown, over: { headers?: Record<string, string>; session?: typeof RW; agent?: boolean; platform?: string } = {}) => {
    const mod = makeAppsModule(undefined, { ...r.opts, platform: over.platform ?? "darwin" });
    const req = new Request(`${BASE}/api/machine/apps/quit`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers }, body: JSON.stringify(b) });
    if (over.agent) markActor(req, "manager:abcdef123456");
    return mod.write(req, undefined as never, "/api/machine/apps/quit", over.session ?? RW, PORT);
  };

  test("the owner's page on this computer gets the result", async () => {
    const r = rig();
    const res = await post(r, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "shown" });
  });

  test("an agent, a foreign origin, a proxy, no token and a read-only page get 403, and signal nothing", async () => {
    const r = rig();
    const quit = { ...body, mode: "quit" };
    expect((await post(r, quit, { agent: true })).status).toBe(403);
    expect((await post(r, quit, { headers: { origin: "http://evil.test" } })).status).toBe(403);
    expect((await post(r, quit, { headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(403);
    expect((await post(r, quit, { headers: { "x-cm-token": "x".repeat(64) } })).status).toBe(403);
    expect((await post(r, quit, { session: RO })).status).toBe(403);
    expect(r.signals).toEqual([]);
    expect(r.ran).toEqual([]);
  });

  test("an agent's and a foreign refusal are audited; confirm: true is required; other platforms get 501", async () => {
    const r = rig();
    await post(r, body, { agent: true });
    expect((await post(r, { ...body, confirm: undefined })).status).toBe(400);
    expect((await post(r, { ...body, pid: "700" })).status).toBe(400);
    expect((await post(r, body, { platform: "linux" })).status).toBe(501);
    const lines = audit();
    expect(lines.map((l) => [l.role, l.decision])).toEqual([["manager", "deny"], ["owner", "deny"], ["owner", "deny"], ["owner", "deny"]]);
    expect(r.ran).toEqual([]);
  });

  test("a request that fails the token check is audited as refused, with no target", async () => {
    const r = rig();
    expect((await post(r, body, { headers: { "x-cm-token": "x".repeat(64) } })).status).toBe(403);
    expect((await post(r, body, { headers: { origin: "http://evil.test" } })).status).toBe(403);
    expect(audit().map((l) => [l.rule, l.role, l.decision, l.detail.command])).toEqual([["app-quit:-", "owner", "deny", "- pid - refused"], ["app-quit:-", "owner", "deny", "- pid - refused"]]);
  });

  test("the quit request gets 30 s before Bun cuts it; other paths keep the default", () => {
    const seen: [string, number][] = [];
    const server = { timeout: (req: Request, s: number) => { seen.push([new URL(req.url).pathname, s]); } };
    for (const path of ["/api/machine/apps/quit", "/api/machine/apps", "/api/machine/kill"]) extendQuitIdle(path, new Request(`${BASE}${path}`), server);
    expect(seen).toEqual([["/api/machine/apps/quit", QUIT_IDLE_S]]);
    expect(QUIT_IDLE_S * 1000).toBeGreaterThan(QUIT_WAIT_MS * 2);
  });

  test("a GET to the quit path is not allowed", async () => {
    const mod = makeAppsModule();
    expect((await mod.read({} as never, new URL(`${BASE}/api/machine/apps/quit`)))?.status).toBe(405);
    expect(mod.isWrite("POST", "/api/machine/apps/quit")).toBe(true);
    expect(mod.isWrite("POST", "/api/machine/apps")).toBe(false);
  });
});
