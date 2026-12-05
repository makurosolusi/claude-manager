import { afterEach, describe, expect, test } from "bun:test";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import { flushState, loadState } from "../src/host/host.state.ts";
import { MID_TURN_MESSAGE, MODE_SWITCH_NOTE, SHUTTING_DOWN_MESSAGE, type ManagerRegistry } from "../src/host/manager.registry.ts";
import { BY_SHUTDOWN } from "../src/host/manager.terminal.ledger.ts";
import { bracketedPaste, sanitizePaste, TERMINAL_QUIET_IDLE_MS } from "../src/host/manager.terminal.ts";
import { MIN, T0, termSetup, type TermOpts } from "./manager.terminal.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { isWin } from "./test.platform.ts";

// v0.6.2 review fixes of terminal-mode managers: held turns, paste sanitising, stuck status, exits, mode switch, pid.

const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const setup = (o: TermOpts = {}) => termSetup(regs, home.home, o);
const IDLE = MANAGERS_DEFAULTS.hostIdleSuspendMin * MIN;

describe("turns are never typed over the TUI", () => {
  test("a turn sent while a device holds the keyboard is kept as the note and goes on release", async () => {
    const s = setup();
    const m = await s.terminal();
    const t = s.reg.terminal(m.id)!;
    t.take("dev1", true);
    await s.reg.send(m.id, "first", crypto.randomUUID(), "owner");
    await s.reg.send(m.id, "second", crypto.randomUUID(), "owner");
    expect(s.rec(m.id).note).toBe("first\n\nsecond");
    await Bun.sleep(100);
    expect(s.typed()).toBe("");
    t.take("dev1", false);
    await s.until(() => s.typed().includes("\r"), "held turn");
    expect(s.typed()).toBe("\x1b[200~first\n\nsecond\x1b[201~\r");
    expect(s.rec(m.id).note).toBeUndefined();
  });

  test("a keyboard holder silent for one idle window doesn't hold turns back", async () => {
    const s = setup();
    const m = await s.terminal();
    const t = s.reg.terminal(m.id)!;
    t.take("dev1", true);
    s.clock.t = T0 + IDLE + 1; // the device forgot to release
    await s.reg.send(m.id, "late", crypto.randomUUID(), "owner");
    await s.until(() => s.typed().includes("\r"), "turn past a stale holder");
    expect(s.typed()).toBe("\x1b[200~late\x1b[201~\r");
    expect(s.rec(m.id).note).toBeUndefined();
  });

  test("a turn sent while an approval is open waits for the next stop (relay and waiting-in-terminal alike)", async () => {
    const s = setup();
    const m = await s.terminal();
    const { approval } = s.reg.relayApproval(m.id, { toolName: "Bash", input: { command: "ls" } });
    await s.reg.send(m.id, "after the dialog", crypto.randomUUID(), "owner");
    expect(s.rec(m.id).note).toBe("after the dialog");
    s.reg.resolveTerminal(approval.id);
    s.ledger(m.id, { ev: "prompt" }, { ev: "notify", kind: "permission_prompt" });
    expect(s.pending()).toMatchObject([{ kind: "terminal" }]);
    await s.reg.send(m.id, "and this", crypto.randomUUID(), "owner");
    await Bun.sleep(100);
    expect(s.typed()).toBe("");
    s.ledger(m.id, { ev: "stop" }); // clears the waiting card, then sends the held turn
    await s.until(() => s.typed().includes("\r"), "held turn");
    expect(s.typed()).toBe("\x1b[200~after the dialog\n\nand this\x1b[201~\r");
    expect(s.rec(m.id).note).toBeUndefined();
  });

  test("a relay cut off by the host shutdown is denied by host-shutdown, not answered in the terminal", async () => {
    const s = setup();
    const m = await s.terminal();
    const { approval } = s.reg.relayApproval(m.id, { toolName: "Bash", input: { command: "ls" } });
    s.reg.resolveTerminal(approval.id, true);
    expect(s.approvals.get(approval.id)).toMatchObject({ status: "denied", resolution: "deny", by: BY_SHUTDOWN, message: SHUTTING_DOWN_MESSAGE });
  });

  test("a pending note is cleared only once its paste reached the PTY", async () => {
    const s = setup();
    const m = await s.terminal();
    await s.reg.stop(m.id);
    await s.reg.workerControl(m.id).note("N"); // suspended: queued as the note
    await s.reg.send(m.id, "T", crypto.randomUUID()); // a new TUI, still before its first frame
    const painted = Buffer.from(s.reg.terminal(m.id)!.snapshot().data, "base64").byteLength > 0;
    if (!painted) expect(s.rec(m.id).note).toBe("N");
    await s.until(() => s.typed().includes("\r"), "paste");
    // ConPTY turns Ctrl-C into a console event and parses the paste markers for a child that did not ask for VT input
    // (this stand-in); Claude Code's raw mode asks for it. The text itself arrives the same.
    if (isWin) expect(s.typed()).toEndWith("[claude-manager] N\n\nT\r");
    else expect(s.typed()).toBe("\x03\x03\x1b[200~[claude-manager] N\n\nT\x1b[201~\r"); // the stop's two Ctrl-C reached the first TUI
    expect(s.rec(m.id).note).toBeUndefined();
  });
});

describe("sanitizePaste", () => {
  test("drops C0 (but newline and tab), DEL and C1; CR becomes newline; a leading ! is spaced; a leading / stays", () => {
    expect(sanitizePaste("a\x00b\x03c\x1b[201~d\x7fe\x9bf\u0085g\th\ni")).toBe("abc[201~defg\th\ni");
    expect(sanitizePaste("one\r\ntwo\rthree")).toBe("one\ntwo\nthree");
    expect(sanitizePaste("!rm -rf /")).toBe(" !rm -rf /");
    expect(sanitizePaste("say !hi")).toBe("say !hi");
    expect(sanitizePaste("/compact")).toBe("/compact");
    expect(bracketedPaste("x\ry")).toBe("\x1b[200~x\ny\x1b[201~\r");
  });
});

describe("stuck working", () => {
  test("a notify idle_prompt clears working", async () => {
    const s = setup();
    const m = await s.terminal();
    s.ledger(m.id, { ev: "prompt" });
    expect(s.rec(m.id).status).toBe("working");
    s.ledger(m.id, { ev: "notify", kind: "idle_prompt" });
    expect(s.rec(m.id).status).toBe("waiting");
  });

  test("a PTY quiet for TERMINAL_QUIET_IDLE_MS clears working, but not while a worker runs", async () => {
    const s = setup();
    const m = await s.terminal();
    s.ledger(m.id, { ev: "prompt" }, { ev: "subagent_start", agent_id: "ag1", agent_type: "coder" });
    s.clock.t += TERMINAL_QUIET_IDLE_MS;
    s.reg.ledgerTick();
    expect(s.rec(m.id).status).toBe("working");
    s.ledger(m.id, { ev: "subagent_stop", agent_id: "ag1", agent_type: "coder" });
    expect(s.rec(m.id).status).toBe("working"); // a ledger line is activity
    s.clock.t += TERMINAL_QUIET_IDLE_MS - 1;
    s.reg.ledgerTick();
    expect(s.rec(m.id).status).toBe("working");
    s.clock.t += 1;
    s.reg.ledgerTick();
    expect(s.rec(m.id).status).toBe("waiting");
  });
});

describe("waiting card", () => {
  test("a permission_prompt notify older than an answered approval is skipped", async () => {
    const s = setup();
    const m = await s.terminal();
    const { approval } = s.reg.relayApproval(m.id, { toolName: "Bash", input: { command: "ls" } });
    s.clock.t = T0 + 5_000;
    s.reg.resolveTerminal(approval.id);
    s.clock.t = T0 + 1_000; // the notification was written before the answer
    s.ledger(m.id, { ev: "notify", kind: "permission_prompt" });
    expect(s.pending()).toEqual([]);
    s.clock.t = T0 + 10_000; // a new dialog
    s.ledger(m.id, { ev: "notify", kind: "permission_prompt" });
    expect(s.pending()).toMatchObject([{ kind: "terminal" }]);
  });
});

describe("mode switch mid-turn", () => {
  test("409 while working; force switches and leaves the note", async () => {
    const s = setup();
    const m = await s.terminal();
    s.ledger(m.id, { ev: "prompt" });
    await expect(s.reg.setMode(m.id, "chat", "dev1")).rejects.toMatchObject({ message: MID_TURN_MESSAGE, reason: "conflict" });
    expect(s.rec(m.id).mode).toBe("terminal");
    expect(await s.reg.setMode(m.id, "chat", "dev1", true)).toMatchObject({ mode: "chat", note: MODE_SWITCH_NOTE });
  });

  test("409 while a worker runs even between turns", async () => {
    const s = setup();
    const m = await s.terminal();
    s.ledger(m.id, { ev: "subagent_start", agent_id: "ag1", agent_type: "coder" });
    await expect(s.reg.setMode(m.id, "chat", "dev1")).rejects.toMatchObject({ message: MID_TURN_MESSAGE });
  });
});

describe("reap, crash and pid", () => {
  test("a keyboard holder silent for one idle window no longer keeps the child up", async () => {
    const s = setup();
    const m = await s.terminal();
    const t = s.reg.terminal(m.id)!;
    t.take("dev1", true);
    s.clock.t = T0 + IDLE + 1;
    expect(t.keyboardHolder()).toBe("dev1");
    expect(await s.reg.reapTick()).toEqual([m.id]); // the fresh-holder case is in manager.terminal.test.ts
  });

  test("a terminal crash after a sent turn is a crash, not startup-failed, and keeps no screen text", async () => {
    const s = setup();
    new CrashResumer({
      registry: s.reg, settings: MANAGERS_DEFAULTS, pushHealth: () => undefined, notify: () => undefined, log: () => undefined,
      timers: { set: (fn) => fn, clear: () => undefined },
    });
    const m = await s.terminal();
    await s.reg.send(m.id, "go", crypto.randomUUID());
    await s.until(() => s.typed().includes("\r"), "turn");
    process.kill(s.ptys[0]!.pid, "SIGKILL");
    await s.until(() => s.rec(m.id).pid === null, "exit");
    expect(s.rec(m.id).exit).toMatchObject({ reason: "crash", detail: "crash" });
    expect(JSON.stringify(s.saved())).not.toContain("SIZE");
  });

  test("the child pid is on disk as soon as the child is spawned", async () => {
    const s = setup({ realSave: true });
    const m = await s.terminal();
    expect(loadState().managers.find((r) => r.id === m.id)).toMatchObject({ mode: "terminal", pid: s.ptys[0]!.pid });
    flushState(); // no debounced save may fire after useTempHome restores the real env
  });
});
