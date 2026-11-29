import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { beatSessions, readBeats, workerHealth } from "../policy/heartbeat.ts";

// `claude-manager workers status`: worker health from the beat files alone; the host is not needed.

export const STATUS_USAGE = `Usage: claude-manager workers status [--session <id>] [--json]

Show each worker's state, idle time and last tool, read from its heartbeat file (no host needed).
Default: the sessions started in this directory.`;

/** Beat files older than this belong to no session worth listing. */
const SESSION_MAX_AGE_MS = 86_400_000;
const COLUMNS = ["WORKER", "TYPE", "STATE", "IDLE", "LASTTOOL"];

export interface StatusRow { id: string; type: string; state: string; idleMs: number; lastTool: string | null }
export interface StatusDeps { out?: (text: string) => void; cwd?: string; now?: number }

/** Workers of one session (host manager id or session id), from its beat files. */
export function statusRows(key: string, now: number): StatusRow[] {
  return [...readBeats(key)].map(([id, b]) => {
    const h = workerHealth(b, now);
    return { id, type: b.type, state: h.state, idleMs: h.idleMs, lastTool: b.tool ?? null };
  });
}

const idle = (ms: number) => (ms < 60_000 ? `${Math.floor(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m`);

function table(rows: StatusRow[]): string {
  const cells = [COLUMNS, ...rows.map((r) => [r.id, r.type, r.state, idle(r.idleMs), r.lastTool ?? "-"])];
  const widths = COLUMNS.map((_, i) => Math.max(...cells.map((r) => r[i]!.length)));
  return cells.map((r) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd()).join("\n");
}

/** Runs `workers status`; returns the exit code. */
export function runWorkersStatus(args: string[], deps: StatusDeps = {}): number {
  const { values, positionals } = parseArgs({ args, options: { json: { type: "boolean", default: false }, session: { type: "string" } }, allowPositionals: true });
  if (positionals.length) throw new CliError(STATUS_USAGE);
  const out = deps.out ?? ((t: string) => void console.log(t));
  const now = deps.now ?? Date.now();
  const cwd = deps.cwd ?? process.cwd();
  const keys = values.session ? [values.session] : beatSessions(SESSION_MAX_AGE_MS).filter((s) => s.cwd === cwd).map((s) => s.key);
  const rows = keys.flatMap((k) => statusRows(k, now));
  out(values.json ? JSON.stringify(rows) : rows.length ? table(rows) : "no workers");
  return 0;
}
