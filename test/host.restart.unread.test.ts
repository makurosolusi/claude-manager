// T-1053 (#395): he sent a message while the chat waited for a permission, the service stopped, and after the start the message was gone
// without a word. Whatever ends the child, a message it never read is kept, shown as "Not sent", and goes out once. The registry runs for
// real against a stand-in Claude that queues messages and echoes one when it reads it, as the real one does.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Approvals } from "../src/host/approvals.ts";
import { childPaths } from "../src/host/chat.stdio.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import { health, type HealthContext } from "../src/host/health.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { startManagerHost } from "../src/host/host.daemon.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HostEvent, HostState, ManagerRecord } from "../src/host/host.types.ts";
import { checkpointPath } from "../src/host/manager.checkpoint.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const pids: number[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const pid of pids.splice(0)) {
    try { process.kill(pid, "SIGKILL"); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err; }
  }
});
const home = useTempHome();
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; // test-only
const HIS = { ownerTry: true };
const SAID = "also fix the footer";
const CTX: HealthContext = {
  now: Date.now(), transcriptExists: true, vaultCopy: true, cleanupPeriodDays: 30, transcriptMtimeMs: null, contextPct: null,
  resumeBroken: false, brainFailure: null, claudeVersion: "2.1.400", managedBlocking: [], crashMaxResumes: 3,
};
const warnings = (rec: ManagerRecord) => health(rec, CTX).map((w) => [w.code, w.primaryAction.label]);

/** A chat whose turn waits for a permission, and his message behind it. `next()` is the host after this one, on the state it saved. */
async function waiting() {
  let saved: HostState | null = null;
  const save = (s: HostState) => void (saved = structuredClone(s));
  const bin = join(import.meta.dir, "fixtures", "fake-claude-queue.ts");
  const log = join(home.home, `${crypto.randomUUID()}.log`);
  writeFileSync(log, "");
  const env = { FAKE_LOG: log, CLAUDE_MANAGER_TEST_PID: String(process.pid) };
  const s = setup({ bin, save });
  Object.assign(s.env, env);
  const rec = await s.reg.start({ cwd: projectIn(home.home) });
  pids.push(one(s.reg, rec.id).pid!);
  await s.reg.send(rec.id, "HOLD the release", u(1), "owner", [], "owner", HIS);
  const read = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("user ")).map((l) => l.slice(5));
  await s.until(() => (read().length ? true : undefined), "the first turn");
  const ask = { type: "control_request", request_id: "r-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git push" } } };
  appendFileSync(childPaths(rec.id).out, `${JSON.stringify(ask)}\n`); // as if the child asked
  await s.approval();
  await s.reg.send(rec.id, SAID, u(2), "owner", [], "owner", HIS);
  /** How often he was heard, in every session so far. */
  const heard = () => read().filter((l) => l.includes(SAID)).length;
  const next = () => {
    const n = setup({ bin, save, state: structuredClone(saved!) });
    Object.assign(n.env, env);
    return n;
  };
  /** This host is gone: nothing of it may touch the child any more. */
  const abandon = () => void regs.splice(regs.indexOf(s.reg), 1);
  return { ...s, id: rec.id, read, heard, next, abandon };
}
const recover = (reg: ManagerRegistry, id: string) =>
  buildHandlers({ registry: reg, approvals: new Approvals({ timeoutMin: 0, audit: () => null }), subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: (x) => reg.status(x).manager.note ?? null, agents: async () => null })
    .recover!({ managerId: id, how: "resume", note: true }, {} as never);

describe("a message behind a waiting permission", () => {
  test("a plain stop: the next host says it was not sent, and one tap sends it, once", async () => {
    const s = await waiting();
    await s.reg.stopAll();
    expect(s.heard()).toBe(0);
    const n = s.next();
    const rec = one(n.reg, s.id);
    expect(rec.unread).toMatchObject({ uuids: [u(2)], his: 1, said: SAID });
    expect(health(rec, CTX)[0]!.message).toContain(SAID);
    expect(warnings(rec)).toEqual([["message-unsent", "Send it now"]]); // and no second card with the same button
    await Promise.all([recover(n.reg, s.id), recover(n.reg, s.id)]); // two devices, or a double tap
    await n.turnEnd();
    await Bun.sleep(100);
    expect(s.heard()).toBe(1);
    expect(one(n.reg, s.id).unread).toBeUndefined();
    expect(warnings(one(n.reg, s.id))).toEqual([]);
  }, 20_000);

  test("his next message takes it along, ahead of the new one, once", async () => {
    const s = await waiting();
    await s.reg.stopAll();
    const n = s.next();
    await n.reg.send(s.id, "and now?", u(3), "owner", [], "owner", HIS);
    await n.turnEnd(u(3));
    expect(s.heard()).toBe(1);
    expect(one(n.reg, s.id).unread).toBeUndefined();
  }, 20_000);

  test("cut off with a git step open: Send resumes, then his new words go; one turn, told first, each message once", async () => {
    const s = await waiting();
    new CrashResumer({ registry: s.reg, settings: MANAGERS_DEFAULTS, pushHealth: () => {}, notify: () => {}, log: () => {} });
    process.kill(one(s.reg, s.id).pid!, "SIGKILL");
    await s.until(() => (one(s.reg, s.id).exit?.reason === "crash-unsafe" ? true : undefined), "the unsafe exit");
    expect(warnings(one(s.reg, s.id)).map(([code]) => code)).toEqual(["message-unsent", "crash-unsafe"]);
    await s.reg.resume(s.id); // the strip's Send on a stopped chat: resume without the note, then his words
    expect(s.read()).toHaveLength(1); // resumed, and no turn of its own
    expect(one(s.reg, s.id).note).toContain("Check the current state before redoing anything");
    await s.reg.send(s.id, "then deploy", u(3), "owner", [], "owner", HIS);
    await s.turnEnd(u(3));
    await Bun.sleep(100);
    const [, turn, ...more] = s.read();
    expect(more).toEqual([]);
    const at = ["You were restarted after a crash", "Check the current state before redoing anything", SAID, "then deploy"].map((x) => turn!.indexOf(x));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(turn!.split("then deploy")).toHaveLength(2);
    expect(s.heard()).toBe(1);
    expect(one(s.reg, s.id).note).toBeUndefined();
  }, 20_000);

  test("cut off by a restart: his words alone carry what happened, in front of them", async () => {
    const s = await waiting();
    await s.reg.takeBack(s.id, u(2));
    await s.reg.stopAll();
    const n = s.next();
    expect(one(n.reg, s.id).note).toBeUndefined(); // no note: autopilot does not go on with it by itself
    await n.reg.send(s.id, "go on", u(3), "owner", [], "owner", HIS);
    await n.turnEnd(u(3));
    expect(s.read().slice(1)).toEqual([expect.stringMatching(/The host restarted while you were working; check the last step.*go on$/)]);
  }, 20_000);

  test("cut off by a restart: Resume tells it what happened, once, and it goes on", async () => {
    const s = await waiting();
    await s.reg.takeBack(s.id, u(2));
    await s.reg.stopAll();
    const n = s.next();
    await Promise.all([recover(n.reg, s.id), recover(n.reg, s.id)]);
    await n.turnEnd();
    await Bun.sleep(100);
    expect(s.read().slice(1)).toEqual([expect.stringContaining("The host restarted while you were working")]);
  }, 20_000);

  test("a forced stop (every child killed) keeps it too", async () => {
    const s = await waiting();
    await s.reg.killAll();
    expect(warnings(one(s.next().reg, s.id))[0]).toEqual(["message-unsent", "Send it now"]);
  }, 20_000);

  test("the child crashed under a running host: kept, and it goes with the resume", async () => {
    const s = await waiting();
    process.kill(one(s.reg, s.id).pid!, "SIGKILL");
    await s.until(() => (one(s.reg, s.id).pid === null ? true : undefined), "the exit");
    expect(one(s.reg, s.id).unread).toMatchObject({ his: 1, said: SAID });
    await s.reg.sendNote(s.id, u(4)); // what the automatic resume does
    await s.turnEnd(u(4));
    expect(s.heard()).toBe(1);
  }, 20_000);

  test("a restart hands the child over: it is still in its queue, not told as unsent, and read once", async () => {
    const s = await waiting();
    s.abandon();
    expect((await s.reg.handoffAll()).handedOff).toEqual([s.id]);
    const n = s.next();
    expect(await n.reg.reattachAll()).toMatchObject({ reattached: 1, lost: 0 });
    expect(one(n.reg, s.id).unread).toBeUndefined();
    await n.reg.interrupt(s.id, { by: "owner" });
    await n.turnEnd(u(2));
    expect(s.heard()).toBe(1);
  }, 20_000);

  test("the host and the child died together (power cut): the checkpoint still has it", async () => {
    const s = await waiting();
    await s.until(() => (existsSync(checkpointPath(s.id)) && readFileSync(checkpointPath(s.id), "utf8").includes(SAID) ? true : undefined), "the checkpoint");
    const checkpoint = readFileSync(checkpointPath(s.id), "utf8");
    const pid = one(s.reg, s.id).pid!;
    s.abandon();
    await s.reg.handoffAll(); // only so that this host lets go of the child: the file a dead host never writes is removed again
    rmSync(childPaths(s.id).handoff);
    writeFileSync(checkpointPath(s.id), checkpoint);
    process.kill(pid, "SIGKILL");
    await s.until(() => { try { process.kill(pid, 0); return undefined; } catch { return true; } }, "the child's death");
    const n = s.next();
    await n.reg.reattachAll();
    await n.until(() => (one(n.reg, s.id).pid === null ? true : undefined), "the exit");
    expect(one(n.reg, s.id).unread).toMatchObject({ his: 1, said: SAID });
    expect(warnings(one(n.reg, s.id))[0]).toEqual(["message-unsent", "Send it now"]);
  }, 20_000);
});

test("the whole host: stopped, started, \"Not sent\" on the open page, and gone from it the moment it is sent", async () => {
  const log = join(home.home, "e2e.log");
  writeFileSync(log, "");
  const heard = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("user ") && l.includes(SAID)).length;
  const boot = () => startManagerHost({
    settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 }, claudeVersion: async () => MIN_CLAUDE,
    registry: { claudeBin: ["bun", join(import.meta.dir, "fixtures", "fake-claude-queue.ts")], env: { PATH: process.env.PATH, FAKE_LOG: log, CLAUDE_MANAGER_TEST_PID: String(process.pid) }, timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000 } },
  });
  const until = async (ok: () => boolean, what: string) => { for (const end = Date.now() + 8000; !ok(); await Bun.sleep(10)) if (Date.now() > end) throw new Error(`no ${what}`); };
  let host = await boot();
  let stop = () => {};
  try {
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: projectIn(home.home) } });
    await hostCall({ verb: "send", args: { managerId: m.id, text: "HOLD the release", uuid: u(1), owner: true } });
    await until(() => readFileSync(log, "utf8").includes("HOLD"), "first turn");
    await hostCall({ verb: "send", args: { managerId: m.id, text: SAID, uuid: u(2), owner: true } });
    await host.shutdown("test");
    host = await boot();
    const seen: HostEvent[] = [];
    stop = hostSubscribe(m.id, (e) => seen.push(e));
    const codes = () => seen.flatMap((e) => (e.type === "health" ? [e.health.map((w) => w.code)] : []));
    await until(() => codes().length > 0, "warning");
    expect(codes()[0]).toContain("message-unsent");
    await hostCall({ verb: "recover", args: { managerId: m.id, how: "resume", note: true } });
    await until(() => codes().length > 1 && !codes().at(-1)!.includes("message-unsent"), "end of the warning");
    await until(() => heard() > 0, "message");
    await Bun.sleep(100);
    expect(heard()).toBe(1);
  } finally {
    stop();
    await host.shutdown("test");
  }
}, 30_000);

test("read messages and taken-back ones are never kept",async () => {
  const s = await waiting();
  expect(await s.reg.takeBack(s.id, u(2))).toBe(true);
  await s.reg.stopAll();
  expect(one(s.next().reg, s.id).unread).toBeUndefined();
  expect(one(s.reg, s.id).note).toBeUndefined();
}, 20_000);

test("a turn of the app that was not read is kept for the manager, but not told as his", async () => {
  const s = await waiting();
  await s.reg.takeBack(s.id, u(2));
  await s.reg.send(s.id, "a helper is done", u(5), "app");
  await s.reg.stopAll();
  const rec = one(s.next().reg, s.id);
  expect(rec.note).toContain("a helper is done");
  expect(rec.unread).toMatchObject({ his: 0 });
  expect(warnings(rec)).toEqual([["host-restart", "Resume"]]);
}, 20_000);
