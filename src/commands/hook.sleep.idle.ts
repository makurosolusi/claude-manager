import { existsSync } from "node:fs";
import { basename } from "node:path";
import { projectKeyOf } from "../host/pins.ts";

// The brain, notify and nodes modules (sqlite) are imported on use: this hook runs on every Stop while asleep.
import type { OpenTask } from "../policy/sleep.tasks.ts";

/** Why a sleeping manager went idle, per allowing stop rule; other rules are not an idle stop. */
const IDLE_REASON: Record<string, string> = {
  "sleep:done": "its report says done",
  "sleep:done-open": "its report says done while tasks are still open",
  "sleep:cap": "the continue budget is used up",
  "sleep:idle": "it repeated itself with no progress",
};

/** Open (not done) tasks in the project's brain; none when there is no brain or it cannot be read. */
export async function openBrainTasks(projectDir: string): Promise<OpenTask[]> {
  try {
    const { readBrain } = await import("../brain/brain.store.ts");
    return readBrain(projectKeyOf(projectDir)).sections.tasks.map(({ id, text }) => ({ id, text }));
  } catch (err) {
    process.stderr.write(`claude-manager hook sleep: brain unreadable (${(err as Error).name}); not checking open tasks\n`);
    return [];
  }
}

/** Tells the owner a sleeping manager stopped (OS notifier, plus a node alert when this machine has a role). Never throws. */
export async function notifyIdle(projectDir: string, rule: string): Promise<void> {
  const reason = IDLE_REASON[rule];
  if (!reason) return;
  const title = `${basename(projectDir)}: manager stopped during sleep — ${reason}`;
  try {
    const { runNotify } = await import("../host/notify.ts");
    const res = await runNotify(null, { kind: "sleep_idle", managerId: "sleep", title });
    if (!res.ok) process.stderr.write(`claude-manager hook sleep: notify failed: ${res.error}\n`);
    // The node role is a plain file; the report goes through the CLI so the sqlite outbox stays out of this hook's imports.
    const { roleFile } = await import("../nodes/nodes.role.ts");
    if (existsSync(roleFile())) {
      const { cliParts } = await import("../guide/guide.cli.ts");
      const proc = Bun.spawn([...cliParts(), "nodes", "report", "--kind", "alert", "--title", title], { stdin: "ignore", stdout: "ignore", stderr: "pipe", cwd: projectDir });
      if ((await proc.exited) !== 0) process.stderr.write(`claude-manager hook sleep: nodes report failed: ${(await new Response(proc.stderr).text()).trim().slice(0, 200)}\n`);
    }
  } catch (err) {
    process.stderr.write(`claude-manager hook sleep: idle notice failed: ${(err as Error).message}\n`);
  }
}
