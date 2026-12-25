import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as store from "../src/brain/brain.store.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { DEFAULT_TIER_MODELS } from "../src/config/config.store.ts";
import type { ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import type { Approval } from "../src/host/approvals.ts";
import type { ModState } from "../src/mod/mod.state.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { HOST_RESTART_NOTE } from "../src/host/crash.recovery.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, hostSubscribe, pingHost } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { writeOwned } from "../src/host/host.owned.ts";
import { hostSockPath, hostStatePath } from "../src/host/host.paths.ts";
import { flushState, loadState, saveState } from "../src/host/host.state.ts";
import type { HostEvent, HostResult, ManagerRecord } from "../src/host/host.types.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { vaultDir } from "../src/host/vault.ts";
import { useTempHome } from "./test.home.ts";
import { CONNECTION_ENV_NAMES } from "../src/claude/connection.env.names.ts";

// End to end: the real daemon, socket and registry, with test/fixtures/fake-claude.ts as `claude`.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
let daemon: DaemonHandle | undefined;
const unsubs: (() => void)[] = [];
const savedFixture = process.env.FAKE_CLAUDE_FIXTURE;
// The shell running the tests may set Claude credentials; a fresh install here has none (else a host-env warning).
const savedCreds = CONNECTION_ENV_NAMES.map((n) => [n, process.env[n]] as const);

beforeEach(() => {
  // No manifest and no config here on purpose: a fresh install must not add host-wide warnings to every manager.
  process.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
  for (const [n] of savedCreds) delete process.env[n];
});
// Registered before useTempHome: bun runs afterEach hooks in registration order, so the daemon stops (its exit
// records, state flush, vault copies) while HOME still points at this test's dir, not after it was deleted.
afterEach(async () => {
  for (const u of unsubs.splice(0)) u();
  await daemon?.shutdown("test");
  daemon = undefined;
  if (savedFixture === undefined) delete process.env.FAKE_CLAUDE_FIXTURE;
  else process.env.FAKE_CLAUDE_FIXTURE = savedFixture;
  for (const [n, v] of savedCreds) if (v !== undefined) process.env[n] = v;
});
const home = useTempHome();

const boot = async (o: Parameters<typeof startManagerHost>[0] = {}) =>
  (daemon = await startManagerHost({
    settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 },
    claudeVersion: async () => MIN_CLAUDE,
    registry: { claudeBin: ["bun", FAKE], timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, interruptAckMs: 500 } },
    ...o,
  }));

/** Polls `get` until it holds. The deadline only names what never came; the 20 s test timeout is the real bound. */
async function until<T>(get: () => T | undefined | false, what: string, ms = 15_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
    const v = get();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms`);
  }
}

/** A subscription over its own connection; resolves once the snapshot arrived. */
async function subscribe(managerId: string) {
  const events: HostEvent[] = [];
  unsubs.push(hostSubscribe(managerId, (e) => events.push(e)));
  await until(() => events.length > 0, "snapshot");
  const evs = () => events.flatMap((e) => (e.type === "ev" ? [e.ev as UiEvent] : []));
  return { events, turnEnd: (uuid: string) => until(() => evs().find((e) => e.type === "turn_end" && e.userMessageUuid === uuid), `turn_end ${uuid}`) };
}

const project = () => {
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
};
const start = (cwd = project()) => hostCall<ManagerRecord>({ verb: "start", args: { cwd } });
const send = (managerId: string, uuid: string, text = "hi") => hostCall({ verb: "send", args: { managerId, text, uuid } });
const list = async () => (await hostCall<HostResult<"list">>({ verb: "list", args: {} })).managers;

describe("host end to end", () => {
  test("start, subscribe (snapshot first, then live events), and an approval round trip", async () => {
    process.env.FAKE_CLAUDE_FIXTURE = "permission-allow";
    await boot();
    const m = await start();
    expect(m).toMatchObject({ pinned: true, status: "waiting" });
    const sub = await subscribe(m.id);
    expect(sub.events[0]).toEqual({ type: "snapshot", managerId: m.id, events: [] });
    await send(m.id, "u-1", "run git status");
    const approval = await until(() => sub.events.find((e) => e.type === "approval")?.approval as Approval | undefined, "approval");
    expect((await hostCall<HostResult<"approvals">>({ verb: "approvals", args: {} })).items.map((a) => a.id)).toEqual([approval.id]);
    const answered = await hostCall<Approval>({ verb: "approval.answer", args: { approvalId: approval.id, decision: "allow", by: "loopback" } });
    expect(answered).toMatchObject({ status: "allowed", by: "loopback" });
    await sub.turnEnd("u-1"); // the fake exits 2 instead when the answer isn't allow
    expect(sub.events.find((e) => e.type === "resolved")).toMatchObject({ approvalId: approval.id, decision: "allow" });
    await expect(hostCall({ verb: "approval.answer", args: { approvalId: approval.id, decision: "deny", by: "loopback" } })).rejects.toMatchObject({ status: 409 });
    await expect(hostCall({ verb: "send", args: { managerId: "nope", text: "x", uuid: "u" } })).rejects.toMatchObject({ status: 404 });
    await expect(hostCall({ verb: "send", args: { managerId: m.id } as never })).rejects.toMatchObject({ status: 400 });
    expect((await hostCall<HostResult<"status">>({ verb: "status", args: { managerId: m.id } })).manager.status).toBe("waiting");
  }, 20_000);

  test("the host writes the mod state with a model before the spawn", async () => {
    process.env.FAKE_CLAUDE_FIXTURE = "permission-allow";
    const mods: ModState[] = [];
    await boot({ writeModState: (s) => void mods.push(s) });
    await expect(hostCall({ verb: "triage.stats", args: {} } as never)).rejects.toMatchObject({ status: 400 }); // the verb is gone
    const m = await start();
    expect(mods.at(-1)?.perManager[m.id]?.model).toBe(DEFAULT_TIER_MODELS.think); // no explicit model: the role default, as a full id
    const sub = await subscribe(m.id);
    await send(m.id, "u-1", "run git status");
    const approval = await until(() => sub.events.find((e) => e.type === "approval")?.approval as Approval | undefined, "approval");
    await hostCall({ verb: "approval.answer", args: { approvalId: approval.id, decision: "allow", by: "loopback" } });
    await sub.turnEnd("u-1");
  }, 20_000);

  test("a fresh idle manager in a fresh home has no health warnings, before and after its first turn", async () => {
    await boot();
    const m = await start();
    const status = () => hostCall<HostResult<"status">>({ verb: "status", args: { managerId: m.id } });
    expect(await status()).toMatchObject({ health: [], crashMax: MANAGERS_DEFAULTS.crashMaxResumes });
    const sub = await subscribe(m.id);
    await send(m.id, "u-1");
    await sub.turnEnd("u-1");
    expect((await status()).health).toEqual([]);
    expect(sub.events.some((e) => e.type === "health")).toBe(false);
  }, 20_000);

  test("a mid-turn crash of a pinned manager counts down to a resume; Resume now resumes it and cancels the timer", async () => {
    process.env.FAKE_CLAUDE_FIXTURE = "crash";
    await boot();
    const m = await start();
    const sub = await subscribe(m.id);
    await send(m.id, "u-1", "write a long essay");
    const h = await until(() => sub.events.find((e) => e.type === "health"), "health");
    expect(h).toMatchObject({ managerId: m.id, health: [{ code: "crash-resuming", primaryAction: { label: "Resume now", verb: "recover", args: { how: "resume" } } }] });
    expect((h as { health: { message: string }[] }).health[0]!.message).toMatch(/^Resuming after crash in (9|10) s · 1\/3$/);
    expect(sub.events.some((e) => e.type === "status" && e.status === "exited")).toBe(true);
    const [rec] = await list();
    expect(rec).toMatchObject({ status: "exited", pid: null, exit: { reason: "crash" } });
    expect(rec!.restarts).toHaveLength(1);
    expect(Date.parse(rec!.resumeAt!)).toBeGreaterThan(Date.now());
    process.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    const resumed = await hostCall<ManagerRecord>({ verb: "recover", args: { managerId: m.id, how: "resume" } });
    expect(resumed.pid).toBeNumber();
    expect((await list())[0]!.resumeAt).toBeUndefined();
  }, 20_000);

  test("resume after stop restores the transcript from the vault", async () => {
    await boot();
    const m = await start();
    const sub = await subscribe(m.id);
    await send(m.id, "u-1");
    await sub.turnEnd("u-1");
    const transcript = join(home.claude, "projects", "-proj", `${m.id}.jsonl`);
    mkdirSync(join(transcript, ".."), { recursive: true });
    writeFileSync(transcript, `${JSON.stringify({ type: "user", uuid: "t1", message: { content: "hello" } })}\n`);
    expect((await hostCall<ManagerRecord>({ verb: "stop", args: { managerId: m.id } })).status).toBe("suspended");
    expect(existsSync(join(vaultDir(), `${m.id}.jsonl`))).toBe(true); // copied on exit
    rmSync(transcript);
    await send(m.id, "u-2");
    await sub.turnEnd("u-2");
    expect(readFileSync(transcript, "utf8")).toContain('"uuid":"t1"');
    expect(sub.events).toContainEqual({ type: "ev", managerId: m.id, ev: { type: "system", kind: "restored", text: "Restored from vault", at: expect.any(Number) } }); // `at`: the page tells a replayed note by it
    // the cut brain mode starts a fresh manager in the same cwd, pinned in place of the old one
    const fresh = await hostCall<ManagerRecord>({ verb: "recover", args: { managerId: m.id, how: "brain" } });
    expect(fresh).toMatchObject({ cwd: m.cwd, pinned: true });
    expect(fresh.id).not.toBe(m.id);
    expect((await list()).find((x) => x.id === m.id)?.pinned).toBe(false);
  }, 20_000);

  test("a manager that was working when the host died loads suspended with a host-restart warning", async () => {
    const id = crypto.randomUUID();
    saveState({ version: 1, pins: {}, managers: [{
      id, cwd: project(), projectKey: "-proj", brainKey: "-proj", agent: "manager", mode: "chat", pinned: false, status: "working", transcriptPath: null,
      createdAt: new Date().toISOString(), lastEventAt: null, pid: 99999, exit: null, restarts: [],
    }] });
    await boot();
    expect((await list())[0]).toMatchObject({ status: "suspended", pid: null, exit: { reason: "host-restart" } });
    const sub = await subscribe(id);
    expect(await until(() => sub.events.find((e) => e.type === "health"), "health")).toMatchObject({ health: [{ code: "host-restart" }] });
    expect(sub.events[0]!.type).toBe("snapshot");
    await expect(hostCall({ verb: "recover", args: { managerId: id, how: "vault" } })).rejects.toMatchObject({ status: 409 });
    await expect(hostCall({ verb: "recover", args: { managerId: id, how: "later" as never } })).rejects.toMatchObject({ status: 400 });
    expect((await list())[0]!.note).toBe(HOST_RESTART_NOTE); // stored on the record, so it survives another restart
    await hostCall({ verb: "recover", args: { managerId: id, how: "resume", note: true } });
    const note = await until(() => sub.events.find((e) => e.type === "ev" && (e.ev as UiEvent).type === "system"), "host-restart note");
    expect(note).toEqual({ type: "ev", managerId: id, ev: { type: "system", kind: "host-restart", text: "Host restarted", at: expect.any(Number) } });
    await until(() => sub.events.some((e) => e.type === "status" && e.status === "working"), "the note's turn");
  }, 20_000);

  test("a corrupt state file is saved aside; the host starts from owned.json and shows a dismissable warning", async () => {
    const id = crypto.randomUUID();
    const cwd = project();
    const transcript = join(home.claude, "projects", "-proj", `${id}.jsonl`);
    mkdirSync(join(transcript, ".."), { recursive: true });
    writeFileSync(transcript, `${JSON.stringify({ type: "user", cwd, message: { content: "hi" } })}\n`);
    writeOwned({ [id]: 1 });
    writeFileSync(hostStatePath(), "{not json");
    await boot();
    expect(await list()).toEqual([expect.objectContaining({ id, cwd, status: "suspended", transcriptPath: transcript })]);
    const [w] = (await pingHost())!.health!;
    expect(w).toMatchObject({ code: "state-corrupt", primaryAction: { label: "Dismiss", verb: "health.dismiss", args: { code: "state-corrupt" } } });
    const saved = /saved as (\S+)$/.exec(w!.message)![1]!;
    expect(readFileSync(join(hostStatePath(), "..", saved), "utf8")).toBe("{not json");
    expect(await hostCall({ verb: "health.dismiss", args: { code: "state-corrupt" } })).toEqual({ dismissed: true });
    expect((await pingHost())!.health).toEqual([]);
    expect(existsSync(join(hostStatePath(), "..", saved))).toBe(true); // dismissing keeps the file
  }, 20_000);

  test("shutdown stops every child, records them suspended and closes the socket", async () => {
    await boot();
    const m = await start();
    const sub = await subscribe(m.id);
    await send(m.id, "u-1");
    await sub.turnEnd("u-1");
    const pid = (await list())[0]!.pid!;
    await hostCall({ verb: "shutdown", args: {} });
    await daemon!.closed;
    daemon = undefined;
    flushState();
    expect(loadState().managers[0]).toMatchObject({ id: m.id, status: "suspended", pid: null, exit: { reason: "host-stop" } }); // a quiet chat gets no "host restarted while working" warning, and he did not stop it
    expect(existsSync(hostSockPath())).toBe(false);
    expect(() => process.kill(pid, 0)).toThrow();
  }, 20_000);

  test("shutdown records host-restart only for a chat that was busy (here: an approval pending)", async () => {
    process.env.FAKE_CLAUDE_FIXTURE = "permission-allow";
    await boot();
    const m = await start();
    const sub = await subscribe(m.id);
    await send(m.id, "u-1", "run git status");
    await until(() => sub.events.find((e) => e.type === "approval"), "approval");
    expect((await hostCall<HostResult<"busy">>({ verb: "busy", args: {} })).chats.map((c) => c.id)).toEqual([m.id]);
    await hostCall({ verb: "shutdown", args: {} });
    await daemon!.closed;
    daemon = undefined;
    flushState();
    expect(loadState().managers[0]).toMatchObject({ id: m.id, status: "suspended", exit: { reason: "host-restart" } });
  }, 20_000);
});

describe("host boot and shutdown ordering", () => {
  /** test-only: the daemon with a spawn tap recording every turn written to a child. */
  const bootWith = (o: Parameters<typeof startManagerHost>[0] = {}) => {
    const sent: string[] = [];
    const spawn = (cmd: string[], opts: Parameters<typeof ChatProcess.spawn>[1]) => {
      const child = ChatProcess.spawn(cmd, opts);
      const write = child.send.bind(child);
      child.send = (text, uuid) => (sent.push(text), write(text, uuid));
      return child;
    };
    return startManagerHost({
      settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 },
      claudeVersion: async () => MIN_CLAUDE,
      registry: { claudeBin: ["bun", FAKE], timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, interruptAckMs: 500 }, spawn },
      ...o,
    }).then((d) => ((daemon = d), sent));
  };

  test("the first start after boot sees the install manifest: hooks inject, the summary is not prepended too", async () => {
    const cwd = project();
    const key = projectKeyOf(cwd);
    const empty = store.readBrain(key);
    store.writeBrain(key, { seq: 1, sections: { ...empty.sections, goal: [{ id: "b1", text: "Ship v0.6.1", src: "owner", at: new Date().toISOString() }] } }, empty.etag);
    const installs = [{ scope: "user", hooks: [{ event: "SessionStart", group: {} }], settingsPath: join(home.claude, "settings.json") }] as never;
    // A slow manifest read: before the fix the socket opened first, so this start saw no hooks and prepended the summary.
    const sent = await bootWith({ loadInstalls: async () => (await Bun.sleep(200), installs) });
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd, prompt: "hello" } });
    expect(m.brainKey).toBe(key);
    await until(() => sent.length > 0, "first turn");
    expect(sent[0]).toBe("hello");
  }, 20_000);

  test("children stopped at shutdown start no exit checkpoint", async () => {
    let summarized = 0;
    const summarize = async () => (summarized++, { ops: [], costUsd: 0, model: "haiku" });
    await bootWith({ brain: { summarize, queueFile: join(home.home, "q.jsonl") } });
    const m = await start();
    const transcript = join(home.claude, "projects", m.projectKey, `${m.id}.jsonl`);
    mkdirSync(join(transcript, ".."), { recursive: true });
    writeFileSync(transcript, `${JSON.stringify({ type: "user", uuid: "t1", message: { content: "hello" } })}\n`);
    const sub = await subscribe(m.id);
    await send(m.id, "u-1");
    await sub.turnEnd("u-1");
    for (const end = Date.now() + 15_000; !(await list())[0]!.transcriptPath; await Bun.sleep(20)) if (Date.now() > end) throw new Error("no transcript path");
    await daemon!.shutdown("test");
    daemon = undefined;
    await Bun.sleep(100);
    expect(summarized).toBe(0);
  }, 20_000);
});
