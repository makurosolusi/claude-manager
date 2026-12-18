import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { classifyProcesses, type ClassifyCtx } from "../src/machine/process.classify.ts";
import { KILL_GRACE_MS } from "../src/machine/process.kill.ts";
import type { PsRow } from "../src/machine/process.scan.ts";
import { auditStop } from "../src/machine/process.stop.audit.ts";
import { commandId, lookProcess, readProcesses, stopProcess, type ProcLook, type ProcSnapshot, type StopOpts, type StopTarget, type StopWho } from "../src/machine/process.stop.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { markActor } from "../src/server/access.guard.ts";
import type { ProcRow } from "../src/server/machine.types.ts";
import { makeStopModule } from "../src/server/stop.process.api.ts";
import { ProcessesPanel } from "../src/web/components/machine.processes.tsx";
import { stopProcessText } from "../src/web/lib/machine.stop.ts";
import { BASE, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { posixOnly } from "./test.platform.ts";
import { useTempHome } from "./test.home.ts";

// test-only: fake ps rows and a recording signal. The one real signal goes to a child this file spawned itself (a copy of
// `sleep` named `claude` in a temp dir), by pid, never by name.
useTempHome();
const NOW = 1_800_000_000_000;
const AGE = 7200;
const SELF = 30;
const ps = (pid: number, command: string, over: Partial<PsRow> = {}): PsRow => ({ pid, ppid: 1, uid: 501, ageSec: AGE, rssKb: 100, cpu: 0, stat: "S", tty: "??", command, ...over });
const CTX: ClassifyCtx = { selfPid: SELF, selfPpid: 31, hostPid: 10, records: [], dashboards: [], liveBin: null, now: NOW };
const ROWS: PsRow[] = [
  ps(10, "claude-manager host serve"),
  ps(11, "/usr/local/bin/claude --agent manager", { ppid: 10 }),
  ps(12, "bash -c work", { ppid: 11 }),
  ps(20, "/usr/local/bin/claude auth login", { ppid: 100, tty: "ttys001" }),
  ps(21, "vim notes.txt", { ppid: 100, tty: "ttys001" }),
  ps(SELF, "claude-manager dashboard --port 5999", { ppid: 31 }),
  ps(40, "/Applications/Chromium --headless --remote-debugging-port=9222", { ppid: 1 }),
];
const snap = (rows: PsRow[]): ProcSnapshot => ({ ps: new Map(rows.map((p) => [p.pid, p])), procs: new Map(classifyProcesses(rows, CTX).map((p) => [p.pid, p])) });
const startOf = (pid: number) => snap(ROWS).procs.get(pid)!.startedAt;
const target = (pid: number, over: Partial<StopTarget> = {}): StopTarget => ({ pid, startedAt: startOf(pid), commandId: commandId(ROWS.find((r) => r.pid === pid)!.command), ...over });
const WHO: StopWho = { agent: false, id: null };

interface Rig { signals: [number, string][]; audits: string[]; opts: StopOpts; world: { rows: PsRow[] } }
/** A fake world; `afterTerm` is what the grace sleep changes (a process exiting, or the pid being reused). */
function rig(afterTerm?: (world: Rig["world"]) => void): Rig {
  const signals: [number, string][] = [];
  const audits: string[] = [];
  const world = { rows: ROWS };
  const opts: StopOpts = {
    read: async () => snap(world.rows), signal: (pid, sig) => void signals.push([pid, sig]),
    sleep: async (ms) => { expect(ms).toBe(KILL_GRACE_MS); afterTerm?.(world); },
    audit: (_who, pid, command, outcome) => { audits.push(`${pid}|${command}|${outcome}`); return null; },
    selfPids: [SELF, 31],
  };
  return { signals, audits, opts, world };
}

describe("stopProcess", () => {
  test("SIGTERM to the one pid; it exited, so no SIGKILL; the audit names pid, command and result", async () => {
    const r = rig((w) => { w.rows = ROWS.filter((p) => p.pid !== 20); });
    const res = await stopProcess(target(20), WHO, r.opts);
    expect(res).toMatchObject({ pid: 20, outcome: "stopped" });
    expect(r.signals).toEqual([[20, "SIGTERM"]]);
    expect(r.audits).toEqual(["20|/usr/local/bin/claude auth login|stopped"]);
  });

  test("SIGKILL only when the same process still runs after the grace period", async () => {
    const r = rig();
    expect((await stopProcess(target(20), WHO, r.opts)).outcome).toBe("killed");
    expect(r.signals).toEqual([[20, "SIGTERM"], [20, "SIGKILL"]]);
  });

  test("a pid reused by another command during the grace period is never SIGKILLed", async () => {
    const r = rig((w) => { w.rows = ROWS.map((p) => (p.pid === 20 ? { ...p, command: "/usr/local/bin/claude --other" } : p)); });
    expect((await stopProcess(target(20), WHO, r.opts)).outcome).toBe("stopped");
    expect(r.signals).toEqual([[20, "SIGTERM"]]);
  });

  test("a changed start time is refused and nothing is signalled", async () => {
    const r = rig();
    const old = new Date(Date.parse(startOf(20)) - 3_600_000).toISOString();
    const res = await stopProcess(target(20, { startedAt: old }), WHO, r.opts);
    expect(res.outcome).toBe("refused");
    expect(res.message).toContain("no longer the process you confirmed");
    expect(r.signals).toEqual([]);
    expect(r.audits[0]).toStartWith("20|/usr/local/bin/claude auth login|refused:");
  });

  test("a changed command line is refused and nothing is signalled", async () => {
    const r = rig();
    const res = await stopProcess(target(20, { commandId: commandId("/usr/local/bin/claude auth logout") }), WHO, r.opts);
    expect(res.outcome).toBe("refused");
    expect(r.signals).toEqual([]);
  });

  test("a non-Claude command is refused and unsignalled", async () => {
    const r = rig();
    const res = await stopProcess({ pid: 21, startedAt: startOf(20), commandId: commandId("vim notes.txt") }, WHO, r.opts);
    expect([res.outcome, res.message]).toEqual(["refused", "pid 21 is not Claude Code or claude-manager"]);
    expect(r.signals).toEqual([]);
  });

  test("the dashboard itself, the host, a host-managed manager and its child, and a headless Chrome are refused", async () => {
    const r = rig();
    for (const pid of [SELF, 10, 11, 12, 40]) {
      const res = await stopProcess({ pid, startedAt: startOf(pid), commandId: commandId(ROWS.find((p) => p.pid === pid)!.command) }, WHO, r.opts);
      expect([pid, res.outcome]).toEqual([pid, "refused"]);
    }
    for (const pid of [0, 1, -5, 31]) expect((await stopProcess({ pid, startedAt: startOf(20), commandId: "x" }, WHO, r.opts)).outcome).toBe("refused");
    expect(r.signals).toEqual([]);
  });

  test("the confirmation facts: masked command, start time, and a refusal text for the host", async () => {
    const look = (await lookProcess(20, rig().opts)) as ProcLook;
    expect(look).toMatchObject({ pid: 20, startedAt: startOf(20), command: "/usr/local/bin/claude auth login", cls: "interactive", commandId: commandId("/usr/local/bin/claude auth login") });
    expect(await lookProcess(10, rig().opts)).toContain("can't be stopped here");
    expect(await lookProcess(99, rig().opts)).toContain("not running");
  });
});

describe("the audit entry", () => {
  const audit = () => readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { rule: string; role: string; decision: string; detail: { command: string } });
  test("holds who, pid, command and result; a refusal is a deny", () => {
    expect(auditStop({ agent: false, id: null }, 20, "claude auth login", "stopped")).toBeNull();
    expect(auditStop({ agent: true, id: "manager:abc" }, 10, "claude-manager host serve", "refused: nope")).toBeNull();
    expect(audit().map((l) => [l.rule, l.role, l.decision, l.detail.command])).toEqual([
      ["process-stop", "owner", "allow", "pid 20 claude auth login -> stopped"],
      ["process-stop", "manager", "deny", "pid 10 claude-manager host serve -> refused: nope"],
    ]);
  });
});

describe("POST /api/machine/stop", () => {
  const post = (r: Rig, path: string, b: unknown, over: { agent?: boolean; headers?: Record<string, string> } = {}) => {
    const req = new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers }, body: JSON.stringify(b) });
    if (over.agent) markActor(req, "manager:abcdef123456");
    return makeStopModule(r.opts).write(req, undefined as never, path, RW, PORT);
  };
  const body = () => ({ ...target(20), confirm: true });

  test("the owner previews, then stops exactly that pid", async () => {
    const r = rig((w) => { w.rows = ROWS.filter((p) => p.pid !== 20); });
    const look = await (await post(r, "/api/machine/stop/preview", { pid: 20 })).json() as ProcLook;
    expect(look.command).toBe("/usr/local/bin/claude auth login");
    const res = await post(r, "/api/machine/stop", { pid: 20, startedAt: look.startedAt, commandId: look.commandId, confirm: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ pid: 20, outcome: "stopped" });
    expect(r.signals).toEqual([[20, "SIGTERM"]]);
  });

  test("an agent is refused (ownerOnly), audited, and nothing is read or signalled", async () => {
    const r = rig();
    for (const path of ["/api/machine/stop", "/api/machine/stop/preview"]) {
      const res = await post(r, path, path.endsWith("preview") ? { pid: 20 } : body(), { agent: true });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toContain("Only the owner can do this");
    }
    expect(r.signals).toEqual([]);
    expect(r.audits.map((a) => a.split("|")[2])).toEqual([expect.stringContaining("refused: Only the owner"), expect.stringContaining("refused: Only the owner")]);
  });

  test("confirm is required, a foreign origin is refused, and a changed process is a 409", async () => {
    const r = rig();
    expect((await post(r, "/api/machine/stop", { ...body(), confirm: undefined })).status).toBe(400);
    expect((await post(r, "/api/machine/stop", body(), { headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(403);
    expect((await post(r, "/api/machine/stop", { ...body(), commandId: "0".repeat(16) })).status).toBe(409);
    expect((await post(r, "/api/machine/stop/preview", { pid: 10 })).status).toBe(409);
    expect(r.signals).toEqual([]);
  });

  test("only POST reaches it", async () => {
    const mod = makeStopModule();
    expect(mod.isWrite("POST", "/api/machine/stop")).toBe(true);
    expect(mod.isWrite("POST", "/api/machine/kill")).toBe(false);
    expect((await mod.read({} as never, new URL(`${BASE}/api/machine/stop`)))?.status).toBe(405);
  });
});

describe("the dashboard", () => {
  test("the confirm text names the pid, the command and the start time", () => {
    const look: ProcLook = { pid: 4242, startedAt: "2026-12-18T08:30:15.000Z", command: "/usr/local/bin/claude auth login", commandId: "abc", cls: "interactive", stoppable: true, why: "" };
    const text = stopProcessText(look);
    expect(text).toContain("4242");
    expect(text).toContain("/usr/local/bin/claude auth login");
    expect(text).toContain("2026-12-18 08:30:15 UTC");
  });

  test("a session row gets Stop process only when the page can write", () => {
    const row: ProcRow = { pid: 20, ppid: 1, cls: "interactive", label: "claude", rssMb: 1, cpu: 0, ageSec: 5, startedAt: "x", managerId: null, tty: true, killable: false, why: "has a terminal" };
    const panel = (readOnly: boolean) => renderToStaticMarkup(createElement(ProcessesPanel, { procs: [row], readOnly, busy: false, onStop: () => {}, onStopAll: () => {}, onStopProcess: () => {} }));
    expect(panel(false)).toContain("Stop process");
    expect(panel(true)).not.toContain("Stop process");
  });
});

describe("a real child", () => {
  const dir = mkdtempSync(join(tmpdir(), "stop-process-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  posixOnly("links bun as `claude` and reads ps").test("a `claude` this test spawned is stopped by pid, nothing else is signalled", async () => {
    // Not a copy of `sleep`: on newer Linux it is a multi-call coreutils that refuses to run under the name `claude`.
    const bin = join(dir, "claude");
    const idle = join(dir, "idle.js");
    symlinkSync(process.execPath, bin);
    writeFileSync(idle, "setTimeout(() => {}, 60_000);\n");
    const child = Bun.spawn([bin, idle], { stdio: ["ignore", "ignore", "ignore"] });
    try {
      const snapshot = await readProcesses();
      const ps0 = snapshot.ps.get(child.pid)!;
      const row = snapshot.procs.get(child.pid)!;
      expect(ps0.command).toContain(`${bin} ${idle}`);
      const audits: string[] = [];
      const t: StopTarget = { pid: child.pid, startedAt: row.startedAt, commandId: commandId(ps0.command) };
      const res = await stopProcess(t, WHO, { sleep: async () => void (await child.exited), audit: (_w, pid, cmd, out) => { audits.push(`${pid}|${cmd}|${out}`); return null; } });
      expect(["stopped", "killed"]).toContain(res.outcome);
      expect(child.signalCode).not.toBeNull();
      expect(audits[0]).toStartWith(`${child.pid}|${bin} ${idle}|`);
    } finally {
      child.kill();
    }
  });
});
