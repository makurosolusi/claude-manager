import { parseArgs } from "node:util";
import { housekeep, type HousekeepResult } from "../machine/housekeep.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager housekeep [--dry-run] [--json] [--force]

Autopilot housekeeping, normally run by itself once a day: removes old clean agent worktrees (git refuses dirty, locked
or unmerged ones, and those stay), moves old backups and claude-manager leftovers to the trash, and deletes old event
cursors. Only things claude-manager or its agents created; never your files. Does nothing while autopilot is off.

  --dry-run  Show what would happen; change nothing
  --force    Run even if it ran less than 24 h ago

Example:
  claude-manager housekeep --dry-run`;

/** One readable line per category. */
export function housekeepLines(r: HousekeepResult): string[] {
  if (r.skipped) return [`Housekeeping skipped: ${r.skipped}.`];
  const w = r.dryRun ? "Would" : "Did";
  return [
    `Agent worktrees: ${w === "Would" ? "would remove" : "removed"} ${r.worktrees.removed}${r.dryRun ? "" : ` (${r.worktrees.branches} branches deleted)`}, kept ${r.worktrees.kept}${r.worktrees.keptIgnored ? ` (${r.worktrees.keptIgnored} with ignored files such as .env)` : ""}`,
    `Backups: ${w === "Would" ? "would move" : "moved"} ${r.backups.moved} to trash, kept ${r.backups.kept}`,
    `Leftovers: ${w === "Would" ? "would move" : "moved"} ${r.cleanup.moved} entries to trash`,
    `Event cursors: ${w === "Would" ? "would delete" : "deleted"} ${r.cursors.removed}`,
    `Brain notes: ${w === "Would" ? "would archive" : "archived"} ${r.brain.archived} stale, ${w === "Would" ? "would merge" : "merged"} ${r.brain.merged} duplicates`,
  ];
}

export const housekeepCommand: Command = {
  name: "housekeep",
  summary: "Clean what claude-manager and its agents left behind (autopilot does this daily)",
  usage: USAGE,
  async run(args) {
    let values;
    try {
      ({ values } = parseArgs({ args, options: { "dry-run": { type: "boolean", default: false }, json: { type: "boolean", default: false }, force: { type: "boolean", default: false } }, allowPositionals: false }));
    } catch (err) {
      throw usageError("housekeep", (err as Error).message.replace(/\.$/, ""), USAGE);
    }
    const r = await housekeep({ dryRun: values["dry-run"], force: values.force });
    console.log(values.json ? JSON.stringify(r, null, 2) : housekeepLines(r).join("\n"));
    return 0;
  },
};
