import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { masked } from "../verify/verify.label.ts";
import type { TraceEvent } from "../supervise/worker.trace.ts";
import { type CmdKind, type CmdTimeLine, CMD_MAX_CHARS, SIG_MAX_CHARS } from "./pack.types.ts";

// Command times and flakes out of a worker trace the verify hook already holds (pack plan R1). Pure except `appendCmds`.

const KINDS: [CmdKind, RegExp][] = [
  ["test", /\b(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test|vitest|jest|pytest|go\s+test|cargo\s+test)\b/],
  ["typecheck", /\b(?:tsc|typecheck|type-check)\b/],
  ["build", /\b(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?build|cargo\s+build|go\s+build)\b/],
  ["lint", /\b(?:lint|eslint|biome)\b/],
];
/** A path or a source file argument: a targeted run, not the project's own verify command. */
const TARGETED = /\/|\S\.(?:ts|tsx|js|py|go|rs)\b/;
const MAX_RUNS = 20;
const MAX_FLAKES = 5;
const LINE_KEEP = 200;
const FILE_MAX_BYTES = 128 * 1024;

/** The kind of a project verify command, or null (a targeted run, or not a verify command). */
export function classify(raw: string): { kind: CmdKind; cmd: string } | null {
  const cmd = raw.replace(/^\s*cd\s+\S+\s*&&\s*/, "").split(/\s*(?:\||;|&&|2>&1)\s*/)[0]!.trim();
  if (!cmd || TARGETED.test(cmd)) return null;
  const kind = KINDS.find(([, re]) => re.test(cmd))?.[0];
  return kind ? { kind, cmd: masked(cmd).slice(0, CMD_MAX_CHARS) } : null;
}

const sigOf = (text: string, exit: number | null): string => {
  const line = text.split("\n").find((l) => /fail|error|✗|✘/i.test(l)) ?? `exit ${exit}`;
  return masked(line.trim()).slice(0, SIG_MAX_CHARS);
};

/** The command runs of one worker and the ones that failed then passed with no edit between: null when there are none. */
export function cmdsOfTrace(events: TraceEvent[], role: string, cwd: string, now: Date): CmdTimeLine | null {
  const open = new Map<string, { cmd: string; ts: number; edits: number }>();
  const last = new Map<string, { exit: number | null; edits: number; sig: string }>();
  const runs: CmdTimeLine["runs"] = [];
  const flakes: NonNullable<CmdTimeLine["flakes"]> = [];
  let edits = 0;
  for (const e of events) {
    if (e.kind === "call") {
      if (e.edit) edits++;
      const c = e.cmd ? classify(e.cmd) : null;
      if (c && e.ts !== null) open.set(e.id, { cmd: c.cmd, ts: e.ts, edits });
    } else if (e.kind === "result") {
      const o = open.get(e.id);
      if (!o || e.ts === null) continue;
      open.delete(e.id);
      runs.push({ cmd: o.cmd, ms: Math.max(0, e.ts - o.ts), exit: e.exit });
      const prev = last.get(o.cmd);
      if (prev && prev.exit !== 0 && prev.exit !== null && e.exit === 0 && prev.edits === o.edits) flakes.push({ cmd: o.cmd, sig: prev.sig });
      last.set(o.cmd, { exit: e.exit, edits: o.edits, sig: sigOf(e.text, e.exit) });
    }
  }
  if (!runs.length) return null;
  return { at: now.toISOString(), role, cwd, runs: runs.slice(0, MAX_RUNS), ...(flakes.length ? { flakes: flakes.slice(0, MAX_FLAKES) } : {}) };
}

export const packsDir = (): string => join(appDir(), "packs");

/** Appends one line to `<projectKey>.cmds.jsonl`, keeping the file bounded. Throws with the path on failure. */
export function appendCmds(projectKey: string, line: CmdTimeLine): void {
  const path = join(packsDir(), `${projectKey}.cmds.jsonl`);
  assertTestWriteSafe(path);
  try {
    mkdirSync(packsDir(), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    if (statSync(path).size > FILE_MAX_BYTES) {
      const keep = readFileSync(path, "utf8").split("\n").filter(Boolean).slice(-LINE_KEEP).join("\n");
      writeFileSync(`${path}.tmp`, `${keep}\n`, { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    }
  } catch (err) {
    throw new Error(`append command times ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** The verify hook's call: records the worker's command times; a failure is one stderr line and never touches the report. */
export function noteCmds(projectKey: string, events: TraceEvent[], role: string, cwd: string): void {
  try {
    const line = cmdsOfTrace(events, role, cwd, new Date());
    if (line) appendCmds(projectKey, line);
  } catch (err) {
    process.stderr.write(`claude-manager hook verify-subagent: command times not recorded (${(err as Error).message.slice(0, 300)})\n`);
  }
}
