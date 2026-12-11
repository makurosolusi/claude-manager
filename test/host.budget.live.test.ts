import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { HostBudget } from "../src/host/host.budget.ts";
import type { BudgetState, ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { useTempHome } from "./test.home.ts";

// HostBudget on the real registry with the fake claude: the quiet pause and the --max-budget-usd result.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const TIERS = { basic: "b", work: "w", think: "t" }; // test-only

const after = (cmd: string[], flag: string) => cmd[cmd.indexOf(flag) + 1];
const budgetState = (level: BudgetState["level"], spent: number, limit = 20): BudgetState =>
  ({ level, spentTodayUsd: spent, limitTodayUsd: limit, perManager: {}, at: new Date().toISOString() });

async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

describe("HostBudget on the real registry", () => {
  const home = useTempHome();
  const regs: ManagerRegistry[] = [];
  afterEach(async () => void (await Promise.all(regs.splice(0).map((r) => r.stopAll()))));

  function setup(fixture: string) {
    const cwd = join(home.home, "proj");
    mkdirSync(cwd, { recursive: true });
    const rec: ManagerRecord = {
      id: crypto.randomUUID(), cwd, projectKey: cwd, brainKey: cwd, agent: "manager", mode: "chat", pinned: false, status: "suspended",
      transcriptPath: null, createdAt: new Date().toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
    };
    const cmds: string[][] = [];
    let budget: HostBudget | undefined;
    const reg = new ManagerRegistry({
      claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
      env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fixture }, onEvent: (e) => budget?.onEvent(e), settings: { ...MANAGERS_DEFAULTS },
      loadSnapshot: () => null, save: () => undefined, state: { version: 1, managers: [rec], pins: {} },
      log: () => undefined, findTranscript: () => null, restore: async () => {},
      timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000 },
      spawn: (cmd, opts) => (cmds.push(cmd), ChatProcess.spawn(cmd, opts)),
      budget: { remainingUsd: (id) => budget?.remainingUsd(id) ?? null },
    });
    regs.push(reg);
    budget = new HostBudget({
      reg, log: () => undefined, onEvent: () => undefined, writeModState: () => undefined,
      modBase: () => ({ routing: "auto", planGuard: true, tiers: TIERS }),
    });
    const exitReason = () => reg.list()[0]!.exit?.reason;
    return { reg, rec, cmds, budget, exitReason };
  }

  test("an error_max_budget_usd result stops the child (reason budget); the next send respawns with a fresh cap or is refused", async () => {
    const s = setup("max-budget");
    s.budget.apply(budgetState("ok", 10));
    await s.reg.send(s.rec.id, "go", crypto.randomUUID());
    expect(after(s.cmds[0]!, "--max-budget-usd")).toBe("20.0000");
    await until(() => s.exitReason() === "budget", "the budget stop");
    expect(s.reg.list()[0]!.status).toBe("suspended");
    s.budget.apply(budgetState("paused", 16));
    await s.reg.send(s.rec.id, "again", crypto.randomUUID());
    expect(after(s.cmds[1]!, "--max-budget-usd")).toBe("14.0000");
    await until(() => s.reg.list()[0]!.pid === null, "the second budget stop");
    s.budget.apply(budgetState("runaway", 30));
    await expect(s.reg.send(s.rec.id, "more", crypto.randomUUID())).rejects.toThrow("no budget left");
    expect(s.cmds).toHaveLength(2);
  });

  test("paused with a background worker running: no stop at turn_end, the stop comes once the worker ended", async () => {
    const s = setup("worker-tasks");
    s.budget.apply(budgetState("ok", 15));
    await s.reg.send(s.rec.id, "launch a sleeper", crypto.randomUUID()); // an owner policy answer goes this way, past the gate
    await until(() => s.reg.workerList(s.rec.id).some((w) => w.status === "running"), "the worker");
    await until(() => s.reg.list()[0]!.status === "waiting", "turn 1's end");
    s.budget.apply(budgetState("paused", 20));
    await Bun.sleep(100);
    expect(s.reg.quietChild(s.rec.id)).toBe(false);
    expect(s.reg.list()[0]!.pid).not.toBeNull();
    const w = s.reg.workerList(s.rec.id).find((x) => x.status === "running")!;
    await s.reg.workerControl(s.rec.id).stopTask(w.taskId); // the fixture kills it: task_updated, then task_notification
    await until(() => s.exitReason() === "budget", "the quiet pause");
  });
});
