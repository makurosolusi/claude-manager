import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { chatArgv } from "../src/host/chat.argv.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { readOwned } from "../src/host/host.owned.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { transcriptCwd } from "../src/host/manager.continue.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { resumeNotes } from "../src/host/manager.spawn.ts";
import { QUIET_RESUME_MS, type AgentEntry } from "../src/managers/outside.sessions.ts";
import { useTempHome } from "./test.home.ts";

// Continue here / Fork here (PLAN/10 §6.5) and the chat's system notes, with test/fixtures/fake-claude.ts as `claude`.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const SID = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"; // test-only
const BG_STDERR = "Error: That session is running in the background (4b0cf840). Run `claude attach 4b0cf840` to open it.";
const home = useTempHome();
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});

const ctx = { conn: {}, push: () => undefined, onClose: () => undefined } as HandlerContext;

function project(name = "proj"): string {
  const dir = join(home.home, name);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

/** An outside session's transcript; `cwd` goes into its first entry. */
function transcript(cwd: string | null, id = SID): string {
  const dir = join(home.claude, "projects", "-proj");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, `${JSON.stringify({ type: "user", uuid: "t1", ...(cwd ? { cwd } : {}), message: { content: "hi" } })}\n`);
  return path;
}

function setup(o: { fixture?: string; agents?: AgentEntry[] | null; settings?: Partial<ManagersSettings>; restored?: boolean } = {}) {
  const events: HostEvent[] = [];
  const cmds: string[][] = [];
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
    env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: o.fixture ?? "multi-turn" }, onEvent: (e) => events.push(e),
    settings: { ...MANAGERS_DEFAULTS, ...o.settings }, loadSnapshot: () => null, save: () => undefined, log: () => undefined,
    restore: () => o.restored === true, continueProbeMs: 300, timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, interruptAckMs: 500 },
    spawn: (cmd, opts) => (cmds.push(cmd), ChatProcess.spawn(cmd, opts)),
  });
  regs.push(reg);
  const handlers = buildHandlers({
    registry: reg, approvals: new Approvals({ timeoutMin: 0 }), subscribers: new Subscribers(), restore: () => "noop",
    health: () => [], crashNote: () => null, agents: async () => (o.agents === undefined ? [] : o.agents), // `agents: null` is `claude agents` being unavailable
  });
  const go = (args: Record<string, unknown>) => handlers.continue!(args as never, ctx) as Promise<ManagerRecord>;
  const fail = (args: Record<string, unknown>) => go(args).then(() => null, (e: CliError) => e);
  const system = () => events.flatMap((e) => (e.type === "ev" && (e.ev as UiEvent).type === "system" ? [e.ev as UiEvent] : []));
  return { reg, events, cmds, go, fail, system };
}

describe("continue resume", () => {
  test("adopts the session under its own id, in the transcript's cwd, pinned and host-owned", async () => {
    const cwd = project();
    transcript(cwd);
    const s = setup({ agents: [] });
    const m = await s.go({ sessionId: SID, mode: "resume" });
    expect(m).toMatchObject({ id: SID, cwd, pinned: true, status: "waiting" });
    expect(m.pid).toBeNumber();
    expect(s.cmds[0]).toEqual(["bun", FAKE, ...chatArgv({ id: SID, mode: "resume", agent: "manager", mcpConfig: s.cmds[0]![s.cmds[0]!.indexOf("--mcp-config") + 1] })]);
    expect(s.cmds[0]).not.toContain("--session-id");
    expect(Object.keys(readOwned())).toEqual([SID]);
  });

  test("an explicit cwd wins over the transcript's; no cwd anywhere is a 400", async () => {
    const cwd = project("other");
    transcript(null);
    const s = setup();
    expect(await s.fail({ sessionId: SID, mode: "resume" })).toMatchObject({ reason: "invalid", message: expect.stringContaining("pass cwd") });
    expect((await s.go({ sessionId: SID, mode: "resume", cwd })).cwd).toBe(cwd);
  });

  test("alive or busy in `claude agents` is a 409 that points to Fork; nothing spawns", async () => {
    transcript(project());
    const s = setup({ agents: [{ id: "ab12", sessionId: SID, status: "busy" }] });
    const err = await s.fail({ sessionId: SID, mode: "resume" });
    expect(err).toMatchObject({ reason: "conflict", message: "This session is still busy in another claude process (ab12). Close it there first, or use Fork to copy it into a new manager." });
    expect(s.cmds).toEqual([]);
  });

  test("an agents entry without an id leaves out the process hint, never a placeholder", async () => {
    transcript(project());
    const s = setup({ agents: [{ sessionId: SID, status: "idle" }] });
    const err = await s.fail({ sessionId: SID, mode: "resume" });
    expect(err).toMatchObject({ reason: "conflict", message: "This session is still idle in another claude process. Close it there first, or use Fork to copy it into a new manager." });
  });

  test("without `claude agents`, a resume of a recently written transcript is a 409; a quiet one goes through", async () => {
    const path = transcript(project());
    const s = setup({ agents: null });
    const err = await s.fail({ sessionId: SID, mode: "resume" });
    expect(err).toMatchObject({ reason: "conflict", message: expect.stringContaining("can't confirm the session is idle; use Fork") });
    expect(s.cmds).toEqual([]);
    const old = new Date(Date.now() - QUIET_RESUME_MS - 1000);
    utimesSync(path, old, old);
    expect((await s.go({ sessionId: SID, mode: "resume" })).id).toBe(SID);
    // Fork never needs the idle proof, even for a transcript written just now
    utimesSync(path, new Date(), new Date());
    expect((await setup({ agents: null }).go({ sessionId: SID, mode: "fork" })).forkedFrom).toBe(SID);
  });

  test("a session the host already owns is a 409", async () => {
    transcript(project());
    const s = setup();
    await s.go({ sessionId: SID, mode: "resume" });
    expect(await s.fail({ sessionId: SID, mode: "resume" })).toMatchObject({ reason: "conflict", message: `session ${SID} is already a host manager` });
    expect(s.cmds).toHaveLength(1);
  });

  /** A host-owned SID whose child is down, with `rows` standing in for the live-process list. */
  async function suspended(rows: Record<string, unknown>[]) {
    transcript(project());
    const agents: Record<string, unknown>[] = [];
    const s = setup({ agents: agents as never });
    await s.go({ sessionId: SID, mode: "resume" });
    await s.reg.stop(SID);
    agents.push(...rows);
    return s;
  }

  test("a suspended host manager is returned as is when only a guessed process sits on its session; the next send resumes it", async () => {
    const s = await suspended([{ id: "ab12", sessionId: SID, status: "idle", guessed: true }]);
    expect(await s.go({ sessionId: SID, mode: "resume" })).toMatchObject({ id: SID, pid: null });
    expect(s.cmds).toHaveLength(1);
  });

  test("a suspended host manager whose session a real process holds is still a 409; nothing spawns", async () => {
    const s = await suspended([{ id: "ab12", sessionId: SID, status: "busy" }]);
    expect(await s.fail({ sessionId: SID, mode: "resume" })).toMatchObject({ reason: "conflict", message: expect.stringContaining("in another claude process (ab12)") });
    expect(s.cmds).toHaveLength(1);
  });

  test("a guessed process row does not block resuming a session the host does not own", async () => {
    transcript(project());
    const s = setup({ agents: [{ id: "ab12", sessionId: SID, status: "idle", guessed: true }] });
    expect(await s.go({ sessionId: SID, mode: "resume" })).toMatchObject({ id: SID });
    expect(s.cmds).toHaveLength(1);
  });

  test("an unknown session or a non-UUID is a 404; a bad mode is a 400", async () => {
    const s = setup();
    expect(await s.fail({ sessionId: SID, mode: "resume" })).toMatchObject({ reason: "not_found" });
    expect(await s.fail({ sessionId: "../etc", mode: "fork" })).toMatchObject({ reason: "not_found" });
    expect(await s.fail({ sessionId: SID, mode: "takeover" })).toMatchObject({ reason: "invalid" });
  });

  test("the cap suspends the oldest quiet manager to make room; with every manager busy it is a 409", async () => {
    transcript(project());
    const s = setup({ settings: { hostMaxManagers: 1 } });
    const busy = await s.reg.start({ cwd: project("a"), prompt: "work" });
    expect(await s.fail({ sessionId: SID, mode: "resume" })).toMatchObject({ reason: "conflict", message: expect.stringContaining("every manager is busy") });
    expect(s.reg.list().map((m) => m.id)).toEqual([busy.id]);
  });

  test("a resume refused as a background session is a 409 'use Fork' and leaves no record", async () => {
    const fixture = join(home.home, "bg.jsonl");
    writeFileSync(fixture, `${JSON.stringify({ __cue: "exit", code: 1, stderr: BG_STDERR })}\n`);
    transcript(project());
    const s = setup({ fixture });
    expect(await s.fail({ sessionId: SID, mode: "resume" })).toMatchObject({ reason: "conflict", message: `session ${SID} is running in the background; use Fork` });
    expect(s.reg.list()).toEqual([]);
    expect(readOwned()).toEqual({});
  });
});

describe("continue fork", () => {
  test("a new record under its own session id, forked from the source, even while the source is busy", async () => {
    transcript(project());
    const s = setup({ agents: [{ id: "ab12", sessionId: SID, status: "busy" }] });
    const m = await s.go({ sessionId: SID, mode: "fork" });
    expect(m.id).not.toBe(SID);
    expect(m).toMatchObject({ forkedFrom: SID, pinned: true });
    const cmd = s.cmds[0]!;
    expect(cmd.slice(cmd.indexOf("--resume"), cmd.indexOf("--resume") + 5)).toEqual(["--resume", SID, "--fork-session", "--session-id", m.id]);
    expect(cmd[cmd.indexOf("--name") + 1]).toBe(m.sessionName!); // the manager.lifecycle spawn names a fork
    expect(m.sessionName).toEndWith(" (fork)");
    await s.reg.send(m.id, "hi", "u-1");
    const meta = await until(() => s.events.flatMap((e) => (e.type === "ev" && (e.ev as UiEvent).type === "meta" ? [e.ev as UiEvent] : []))[0]);
    expect(meta).toMatchObject({ type: "meta", sessionId: m.id }); // the fake reports the --session-id it got, like init does
    expect(Object.keys(readOwned())).toEqual([m.id]);
  });
});

describe("system events", () => {
  test("a resume that restored the vault copy says so, in the live event and in the snapshot", async () => {
    const s = setup({ restored: true });
    const m = await s.reg.start({ cwd: project() });
    await s.reg.stop(m.id);
    await s.reg.resume(m.id);
    expect(s.system() as object[]).toEqual([{ type: "system", kind: "restored", text: "Restored from vault", at: expect.any(Number) }]);
    expect(s.reg.status(m.id).events).toEqual(s.system());
  });

  test("a resume after a crash counts it against crashMaxResumes; after a host restart it says so", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    await s.reg.stop(m.id);
    const at = new Date().toISOString();
    s.reg.recordExit(m.id, { exit: { code: 1, signal: null, at, reason: "crash" }, restarts: [at, at], status: "suspended" });
    await s.reg.resume(m.id);
    expect(s.system() as object[]).toEqual([{ type: "system", kind: "restarted", text: "Restarted after crash · 2/3", at: expect.any(Number) }]);
    expect(s.reg.status(m.id).crashMax).toBe(3);
    await s.reg.stop(m.id);
    s.reg.recordExit(m.id, { exit: { code: null, signal: null, at, reason: "host-restart" }, status: "suspended" });
    await s.reg.resume(m.id);
    expect(s.system().at(-1) as object).toEqual({ type: "system", kind: "host-restart", text: "Host restarted", at: expect.any(Number) });
  });

  test("an owner stop resumes silently; resumeNotes stacks a restore with the crash", () => {
    expect(resumeNotes({ restored: false, was: "owner", crashes: 0, crashMax: 3 })).toEqual([]);
    expect(resumeNotes({ restored: true, was: "crash-loop", crashes: 3, crashMax: 3 }).map((e) => e.text)).toEqual(["Restored from vault", "Restarted after crash · 3/3"]);
  });
});

test("transcriptCwd reads the first entry that has a cwd", () => {
  const path = join(home.home, "t.jsonl");
  writeFileSync(path, `${JSON.stringify({ type: "summary" })}\nnot json\n${JSON.stringify({ type: "user", cwd: "/w" })}\n`);
  expect(transcriptCwd(path)).toBe("/w");
  writeFileSync(path, `${JSON.stringify({ type: "summary" })}\n`);
  expect(transcriptCwd(path)).toBeNull();
});

async function until<T>(get: () => T | undefined, ms = 5000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`nothing within ${ms} ms`);
  }
}
