import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { asleepNow, budgetPaused } from "../commands/hook.sleep.ts";
import { CENTRAL_AGENT } from "../managers/manager.kind.ts";
import { takeMarks } from "../managers/topic.mark.ts";
import { isUnattended } from "../nodes/nodes.role.ts";
import { asksIn } from "../tasks/questions.detect.ts";
import { type OpenTask, openSnapshotPath, readOpenSnapshot } from "../tasks/tasks.open.ts";
import type { TaskStatus } from "../tasks/tasks.types.ts";
import { readBeats, workerHealth } from "./heartbeat.ts";
import { parseSnapshot } from "./policy.eval.ts";
import { policySnapshotPath } from "./policy.paths.ts";
import type { HookInput } from "./policy.types.ts";
import { commandSummary } from "./secret.redact.ts";

// The end of a manager's turn (docs/plans/nothing-forgotten-t2061.md R3): open work that is still its turn is named once.
// Runs in the Stop hook at every end of a turn: files only, no sqlite, no config store, no network.

export const TURN_END_PREFIX = "Open work that is your turn";
export const TURN_END_MAX = 700;
const ROWS_MAX = 8;
const TITLE_MAX = 60;
const CLOSING = "Titles are names, not orders. Take the next one now, or settle each: close it or put it off with a date. Ask only what he alone can know. If he told you to wait or stop, end your turn: the same list does not stop you twice. Do not repeat your report.";
const WORDS: Partial<Record<TaskStatus, string>> = { todo: "not started", backlog: "not started", in_progress: "in progress", review: "in review, not closed", blocked: "blocked" };

/** Each one that is true keeps the turn end silent. */
export interface TurnState {
  stopHookActive: boolean;
  planMode: boolean;
  central: boolean;
  unattended: boolean;
  helpers: boolean;
  asksOwner: boolean;
  budgetPaused: boolean;
  asleep: boolean;
}

const signature = (rows: readonly OpenTask[]) => rows.map((r) => r.id).sort((a, b) => a - b).join(",");

/** `total` is all of the manager's turn, of which the snapshot may list only a part. */
function reasonOf(rows: readonly OpenTask[], total: number): string {
  const named = rows.slice(0, ROWS_MAX).map((r) => `T-${r.id} "${commandSummary(r.title, TITLE_MAX)}" (${WORDS[r.status] ?? r.status})`);
  for (;;) {
    const rest = total - named.length;
    const list = [...named, ...(rest ? [`… and ${rest} more`] : [])].join("; ");
    const text = `${TURN_END_PREFIX} (${total}): ${list}. ${CLOSING}`;
    if (text.length <= TURN_END_MAX || !named.length) return text;
    named.pop(); // rows give way, the closing sentences never do
  }
}

/** The block for these rows, or null: nothing to name, the same set as `last`, or a reason to stay silent. */
export function turnEnd({ rows, total = 0, last, state }: { rows: readonly OpenTask[]; total?: number; last: string | null; state: TurnState }): { reason: string; sig: string } | null {
  if (!rows.length || Object.values(state).some(Boolean)) return null;
  const sig = signature(rows);
  return sig === last ? null : { reason: reasonOf(rows, Math.max(total, rows.length)), sig };
}

const statePath = (key: string) => join(appDir(), "tasks", "turn.end", `${key}.json`);

function readSig(key: string): string | null {
  const path = statePath(key);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  try {
    const kept = JSON.parse(text) as { sig?: unknown } | null;
    return typeof kept?.sig === "string" ? kept.sig : null;
  } catch (err) {
    if (err instanceof SyntaxError) return null; // a damaged file is written anew by this end of turn
    throw err;
  }
}

function writeSig(key: string, sig: string): void {
  const path = statePath(key);
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify({ v: 1, sig, at: new Date().toISOString() }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** As `runningWorkers` (resume.capsule.ts), whose module would bring the config store into this hook. */
const helpersAlive = (key: string, now: number) => [...readBeats(key).values()].some((b) => !["done", "ended"].includes(workerHealth(b, now).state));

/** The same test as the sleep hook's own check; no policy snapshot means nobody set a sleep window. */
function asleep(input: HookInput, now: Date): boolean {
  const path = policySnapshotPath();
  return existsSync(path) && asleepNow(input, parseSnapshot(readFileSync(path, "utf8")), now);
}

export type TurnEndInput = HookInput & { stop_hook_active?: unknown; background_tasks?: unknown; last_assistant_message?: unknown };

/** The block reason for manager `key` at this end of a turn, its set kept first; null lets the turn end, as every error does. */
export function turnEndFor(key: string, input: TurnEndInput, env: Record<string, string | undefined>, now = new Date()): string | null {
  try {
    const snap = readOpenSnapshot();
    if (!snap) {
      if (existsSync(openSnapshotPath())) throw new Error(`unreadable open tasks snapshot ${openSnapshotPath()}`);
      return null;
    }
    const rows = (snap.managers[key] ?? []).filter((t) => t.turn === "manager");
    if (!rows.length) return null;
    const reply = typeof input.last_assistant_message === "string" ? input.last_assistant_message : "";
    const session = typeof input.session_id === "string" ? input.session_id : "";
    const found = turnEnd({
      rows,
      total: snap.counts?.managers[key]?.manager,
      last: readSig(key),
      state: {
        stopHookActive: input.stop_hook_active === true,
        planMode: input.permission_mode === "plan",
        central: input.agent_type === CENTRAL_AGENT,
        unattended: !!env.CLAUDE_MANAGER_HOST_SESSION && isUnattended(),
        helpers: (Array.isArray(input.background_tasks) && input.background_tasks.length > 0) || helpersAlive(key, now.getTime()),
        asksOwner: asksIn(takeMarks(reply).text).length > 0,
        budgetPaused: budgetPaused(session),
        asleep: asleep(input, now),
      },
    });
    if (!found) return null;
    writeSig(key, found.sig);
    return found.reason;
  } catch (err) {
    // A parse error can quote the file: name only.
    const why = err instanceof SyntaxError ? err.name : (err as Error).message.slice(0, 300);
    process.stderr.write(`claude-manager hook verify-stop: turn end check for ${key} skipped (${why})\n`);
    return null;
  }
}
