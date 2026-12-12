import { commandSummary } from "../policy/secret.redact.ts";
import { watchText, watchTitle } from "../host/workers.text.ts";
import type { ShellInfo } from "../host/shells.types.ts";
import type { LadderDeps } from "./watchdog.ladder.ts";

// The watchdog's view of background shells: one alert to the manager when a shell passes its expected duration (late) and
// one when it passes twice that (very late), which also notifies the owner. No drain or stop: stopping a shell is the
// owner's click (or the manager's own call). A step is told once per shell, even when it takes the tick a while.

const MIN = 60_000;
const CMD_SHOWN = 80;
const RANK = { ok: 0, late: 1, "very-late": 2 } as const;
const SUGGEST = {
  late: "read the output tail and progress in the shell drawer; let it run if it moves, stop it if it does not",
  "very-late": "read the output tail now and stop it if it makes no progress, or tell the owner why it needs more time",
} as const;

export type ShellWatchDeps = Pick<LadderDeps, "alert" | "idle" | "note" | "notifyOwner" | "log">;

export class ShellWatch {
  private readonly told = new Map<string, number>(); // `${managerId}/${taskId}` -> rank already told

  constructor(private readonly d: ShellWatchDeps) {}

  /** Forgets the shells of managers that are not in `ids` any more (their `step` never runs again to clean up). */
  keep(ids: ReadonlySet<string>): void {
    for (const k of this.told.keys()) if (!ids.has(k.slice(0, k.indexOf("/")))) this.told.delete(k);
  }

  /** Tells the manager (and at very late the owner) of every shell that crossed a step since the last tick; forgets the ended ones. */
  async step(managerId: string, shells: ShellInfo[], now: number): Promise<void> {
    const prefix = `${managerId}/`;
    const live = new Set(shells.map((s) => prefix + s.taskId));
    for (const k of this.told.keys()) if (k.startsWith(prefix) && !live.has(k)) this.told.delete(k);
    for (const s of shells) {
      const key = prefix + s.taskId;
      const rank = RANK[s.state];
      if (rank <= (this.told.get(key) ?? 0)) continue;
      const rid = `shell-${s.taskId.slice(0, 12)}`;
      const progress = s.progress ? ` · ${s.progress.done}/${s.progress.total}` : "";
      const line = watchText({
        rid, type: "shell", elapsedMin: Math.floor((now - s.startedAt) / MIN), expectedMin: Math.round((s.expectedMs ?? 0) / MIN),
        detail: `${s.state}: ${commandSummary(s.cmd, CMD_SHOWN)}${progress}`, suggest: SUGGEST[s.state as "late" | "very-late"],
      });
      try {
        this.d.alert(managerId, `shell:${s.taskId}`, line);
      } catch (err) {
        this.d.log(`watchdog: shell alert for ${s.taskId} of manager ${managerId} failed (retrying next tick): ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      this.told.set(key, rank);
      if (this.d.idle(managerId)) await this.d.note(managerId, line).catch((err: unknown) => this.d.log(`watchdog: shell note to manager ${managerId} failed: ${String(err)}`));
      if (s.state === "very-late") await this.d.notifyOwner(managerId, watchTitle("very-late", "shell", rid)).catch((err: unknown) => this.d.log(`watchdog: shell owner notice for manager ${managerId} failed: ${String(err)}`));
    }
  }
}
