import { afterEach, describe, expect, test } from "bun:test";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { termSetup } from "./manager.terminal.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The three restart stop sites (mode switch, agent switch, connection restart) over the real registry with crash
// recovery wired: each stop is filed as `restart`, never the owner's, and stays quiet: no alert, no note, no resume.

const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

function setup() {
  const t = termSetup(regs, home.home);
  const notified: string[] = [];
  const timers: number[] = [];
  new CrashResumer({
    registry: t.reg, settings: MANAGERS_DEFAULTS, pushHealth: () => undefined, notify: (k) => void notified.push(k), log: () => undefined,
    unattended: () => true, report: () => false, timers: { set: (_fn, ms) => timers.push(ms), clear: () => undefined },
  });
  /** The exit reason of every child that ended, as crash recovery saw it (a respawn clears the record's own). */
  const reasons: (string | undefined)[] = [];
  t.reg.onChildExit((m) => void reasons.push(m.exit?.reason));
  const quiet = (id: string, n: number) => expect([notified, timers, t.rec(id).note ?? null, reasons]).toEqual([[], [], null, Array(n).fill("restart")]);
  return { ...t, notified, quiet, reasons };
}

describe("restart stops stay quiet", () => {
  test("a mode switch (terminal back to chat)", async () => {
    const s = setup();
    const m = await s.terminal();
    await s.reg.setMode(m.id, "chat", "dev1");
    // Two mode switches: chat → terminal stopped the chat child, terminal → chat the TUI.
    await s.until(() => s.rec(m.id).mode === "chat" && s.reasons.length === 2, "the terminal's exit");
    s.quiet(m.id, 2);
  }, 20_000);

  test("an agent switch and a connection restart of a quiet chat", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: s.dir, prompt: "one" });
    await s.until(() => s.rec(m.id).status === "waiting", "the first turn");
    const pid = s.rec(m.id).pid;
    await s.reg.switchAgent(m.id, "backend-manager", "Switched to Backend", "test");
    await s.until(() => s.rec(m.id).agent === "backend-manager" && s.rec(m.id).pid !== pid && s.reasons.length === 1, "the switched child");
    s.quiet(m.id, 1);
    expect(await s.reg.restartWhenIdle(m.id)).toBe("restarted");
    await s.until(() => s.reasons.length === 2, "the restarted child");
    s.quiet(m.id, 2);
  }, 20_000);
});
