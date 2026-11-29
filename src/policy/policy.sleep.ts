import { createHash } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { CliError } from "../cli.error.ts";
import { MAIN_ROW } from "./policy.presets.ts";
import { absDir } from "./policy.eval.paths.ts";
import { type Overlay, SLEEP_BY } from "./policy.overlays.ts";
import type { Capability, HookInput, PolicyEnv, PolicyFs, PolicyResult, PolicyRow, PolicySnapshot, PresetName, SleepConfig, SleepScope } from "./policy.types.ts";

import { HOUR_MS, NIGHT_CAPS, SLEEP_DEFAULT_HOURS, SLEEP_DONE_MARKER, SLEEP_MAX_CONTINUES, SLEEP_MAX_HOURS, SLEEP_MIN_MINUTES } from "./policy.sleep.constants.ts";

// Owner sleep mode (v0.5.0). Hook fast path: light imports only (no config store, no sqlite).
export {
  NIGHT_CAPS, SLEEP_DEFAULT_CONTINUES, SLEEP_DEFAULT_HOURS, SLEEP_DONE_MARKER, SLEEP_MAX_CONTINUES, SLEEP_MAX_HOURS, SLEEP_MIN_MINUTES,
} from "./policy.sleep.constants.ts";

const MINUTE_MS = 60_000;
const ASK_USER_TOOL = "AskUserQuestion", PLAN_MODE = "plan";

/** The row a host-started manager reads (`claude --agent manager`, manager.spawn.ts DEFAULT_AGENT) under `mainUsesAgentRow`. */
export const MANAGER_ROW = "manager";

/**
 * Rows the sleeping sessions read: scope "managers" = the row host managers read (manager, or main with
 * `mainUsesAgentRow` off); "all" (or no scope) = main and that row.
 */
export function nightRows(scope: SleepScope | undefined, mainUsesAgentRow: boolean | undefined): string[] {
  const manager = mainUsesAgentRow === false ? MAIN_ROW : MANAGER_ROW;
  return [...new Set((scope ?? "all") === "all" ? [MAIN_ROW, manager] : [manager])];
}

/**
 * The night overlays for one row: NIGHT_CAPS cells that aren't allow and that the owner didn't set. Never `edit` on the
 * manager row, so a sleeping manager keeps delegating edits to its workers.
 */
export function nightOverlays(preset: PresetName, row: PolicyRow, sleep: Pick<SleepConfig, "until">): Overlay[] {
  return (NIGHT_CAPS[preset] ?? NIGHT_CAPS.strict)
    .filter((c) => !(row.row === MANAGER_ROW && c === "edit"))
    .filter((c) => row.cells[c].source === "preset" && row.cells[c].decision !== "allow")
    .map((cap) => ({ id: `sleep:${row.row}.${cap}`, row: row.row, cap, until: sleep.until, by: SLEEP_BY, reason: "Sleep mode" }));
}

/** Night overlays for every row `nightRows` names (rows missing from `rows` are skipped). */
export function nightOverlaysFor(preset: PresetName, rows: PolicyRow[], sleep: Pick<SleepConfig, "until" | "scope">, mainUsesAgentRow?: boolean): Overlay[] {
  return nightRows(sleep.scope, mainUsesAgentRow).flatMap((name) => {
    const row = rows.find((r) => r.row === name);
    return row ? nightOverlays(preset, row, sleep) : [];
  });
}

/** Overlays for a hook call: the night ones only while asleep in the sleep project. */
export const overlaysFor = (list: Overlay[], asleep: boolean): Overlay[] => (asleep ? list : list.filter((o) => o.by !== SLEEP_BY));

/** Sentence-start noun per capability for the queued and to-manager reasons. */
export const CAP_NOUN: Record<Capability, string> = {
  read: "Reading files", edit: "Editing files", test: "Running tests", shell: "Running shell commands", web: "Web access",
  agents: "Managing agents", git: "Changing git history", push: "Push", mcp: "Using MCP tools", secrets: "Reading secrets",
  control: "Controlling the claude-manager host", delete: "Deleting folders",
};

const pad = (n: number) => String(n).padStart(2, "0");
/** HH:MM of an ISO time in the machine's local time zone; the one formatter for every sleep message. */
export function clockOf(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isSleepScope = (v: unknown): v is SleepScope => v === "managers" || v === "all";
const isCount = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** Throws a 400 CliError unless `cfg` is a valid sleep window starting from `now`. */
export function assertSleep(cfg: unknown, now: Date): asserts cfg is SleepConfig {
  if (!isRecord(cfg)) throw new CliError("sleep: expected an object");
  if (!isTime(cfg.since)) throw new CliError("sleep.since: expected an ISO time");
  if (!isTime(cfg.until)) throw new CliError("sleep.until: expected an ISO time");
  const ahead = Date.parse(cfg.until) - now.getTime();
  if (ahead <= SLEEP_MIN_MINUTES * MINUTE_MS || ahead > SLEEP_MAX_HOURS * HOUR_MS) {
    throw new CliError(`sleep.until: must be more than ${SLEEP_MIN_MINUTES} minutes and at most ${SLEEP_MAX_HOURS} hours from now`);
  }
  if (!isCount(cfg.maxContinues, SLEEP_MAX_CONTINUES)) throw new CliError(`sleep.maxContinues: expected an integer from 0 to ${SLEEP_MAX_CONTINUES}`);
  if (typeof cfg.projectDir !== "string" || !isAbsolute(cfg.projectDir)) throw new CliError("sleep.projectDir: expected an absolute path");
  if (cfg.scope !== undefined && !isSleepScope(cfg.scope)) throw new CliError('sleep.scope: expected "managers" or "all"');
}

const HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const WALL_FORMAT = { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" } as const;

/** Wall-clock fields of an instant in `tz`. */
function wall(ms: number, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", { ...WALL_FORMAT, timeZone: tz }).formatToParts(ms);
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return { y: p.year!, mo: p.month! - 1, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}
/** `tz` offset from UTC at an instant, in ms. */
const offsetMs = (ms: number, tz: string) => {
  const w = wall(ms, tz);
  return Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
};

/**
 * Sleep end time as ISO: `HH:MM` = its next occurrence in `tz` (default the machine's zone), else any ISO time, else
 * (empty input) now + SLEEP_DEFAULT_HOURS. Throws a 400 CliError for anything else. Range checks are `assertSleep`'s job.
 */
export function parseUntil(input: string | undefined, now: Date, tz = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const text = input?.trim() ?? "";
  if (!text) return new Date(now.getTime() + SLEEP_DEFAULT_HOURS * HOUR_MS).toISOString();
  const m = HHMM_RE.exec(text);
  if (m) {
    const today = wall(now.getTime(), tz);
    for (const addDays of [0, 1]) {
      const guess = Date.UTC(today.y, today.mo, today.d + addDays, Number(m[1]), Number(m[2]));
      const at = guess - offsetMs(guess - offsetMs(guess, tz), tz); // second pass settles a DST edge
      if (at > now.getTime()) return new Date(at).toISOString();
    }
  }
  if (!m && isTime(text)) return new Date(text).toISOString();
  throw new CliError(`sleep: bad time "${text}". Use HH:MM or an ISO time`);
}

/** Snapshot `sleep` field: undefined when missing; throws `policy snapshot: bad sleep` when malformed. A v1 `mainRow` is ignored. */
export function parseSleep(raw: unknown): PolicySnapshot["sleep"] {
  if (raw === undefined) return undefined;
  if (!isRecord(raw) || !isTime(raw.since) || !isTime(raw.until) || !isCount(raw.maxContinues)) throw new Error("policy snapshot: bad sleep");
  if (typeof raw.projectDir !== "string" || !isAbsolute(raw.projectDir)) throw new Error("policy snapshot: bad sleep");
  if (raw.scope !== undefined && !isSleepScope(raw.scope)) throw new Error("policy snapshot: bad sleep");
  const scope = raw.scope === undefined ? {} : { scope: raw.scope };
  return { since: raw.since, until: raw.until, projectDir: raw.projectDir, maxContinues: raw.maxContinues, ...scope };
}

/** True when `dir` is `root` or below it (path-boundary check, not a string prefix). */
function within(dir: string, root: string): boolean {
  const rel = relative(root, dir);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
const inSleepProject = (snap: PolicySnapshot, roots: string[]) =>
  !!snap.sleep && roots.some((r) => within(r, snap.sleep!.projectDir));

/** Asleep: a sleep window is set, `now` is before its end, and a (realpath'd) root is inside its project. */
export const asleepAt = (snap: PolicySnapshot, now: Date, roots: string[]): boolean =>
  inSleepProject(snap, roots) && now.getTime() < Date.parse(snap.sleep!.until);

/** What `applySleep` needs from `decide`: asleep or not, the window end, the raw tool name, and main session or not. */
export interface SleepCtx { asleep: boolean; until: string; tool: unknown; main: boolean }

/**
 * Whether this session is one the sleep covers: every session for scope "all" (or a stored sleep without a scope),
 * else only a host-started manager and its workers (the host sets CLAUDE_MANAGER_HOST_SESSION on its children).
 */
export const sleepCovers = (sleep: NonNullable<PolicySnapshot["sleep"]>, hostSession: string | undefined): boolean =>
  (sleep.scope ?? "all") === "all" || !!hostSession;

/**
 * The realpath'd root `asleepAt` checks: CLAUDE_PROJECT_DIR when set, else the hook cwd (spec PLAN/09 §2.2 rule 5).
 * A set project dir wins even when the cwd is elsewhere, so a `cd` into the sleep project can't start sleep rules.
 */
export function sleepRoots(input: HookInput, env: PolicyEnv, fs: PolicyFs): string[] {
  const dir = env.CLAUDE_PROJECT_DIR ? absDir(env.CLAUDE_PROJECT_DIR) : absDir(input.cwd);
  const real = dir ? fs.realpath(dir) : null;
  return real ? [real] : [];
}

/** `decide`'s sleep view: whether this call is asleep. No I/O without a sleep window. */
export function sleepView(input: HookInput, snapshot: PolicySnapshot, fs: PolicyFs, env: PolicyEnv, now: Date) {
  const s = snapshot.sleep;
  const asleep = !!s && sleepCovers(s, env.CLAUDE_MANAGER_HOST_SESSION) && asleepAt(snapshot, now, sleepRoots(input, env, fs));
  const main = input.agent_id === undefined || input.agent_id === null;
  return { snap: snapshot, ctx: { asleep, until: s?.until ?? "", tool: input.tool_name, main } satisfies SleepCtx };
}

/**
 * Post-decide sleep step. While asleep: AskUserQuestion is denied on every row; in the main session (whichever row it
 * reads: main, or the manager row under `mainUsesAgentRow`) `allow` stays allow (night overlays included), an `ask`
 * cell becomes a queued deny; everything else is unchanged. The reason never echoes the input.
 */
export function applySleep(result: PolicyResult, ctx: SleepCtx): PolicyResult {
  if (!ctx.asleep) return result;
  const at = clockOf(ctx.until);
  if (ctx.tool === ASK_USER_TOOL) {
    return { ...result, decision: "deny", rule: "asleep:ask-user", reason: `The owner is asleep until ${at}. Decide yourself, log the decision in your sleep report and continue.` };
  }
  if (!ctx.main) return result;
  if (result.decision === "allow") {
    return { ...result, rule: `asleep:role:${result.row}.${result.cap}`, reason: `claude-manager sleep mode: ${result.row} may use ${result.cap} while the owner is asleep until ${at}.` };
  }
  if (result.decision !== "ask") return result;
  const noun = result.cap ? CAP_NOUN[result.cap] : "This tool";
  return {
    ...result, decision: "deny", rule: `asleep:queued:${result.rule}`,
    reason: `claude-manager sleep mode: the owner is asleep until ${at}. ${noun} is owner-only tonight; do not retry. ` +
      `Add it under "Queued for the owner" in your sleep report (exact command and why), then continue with other work.`,
  };
}

export interface StopInput {
  asleep: boolean;
  /** The session is one sleep mode may continue (the caller's check). */
  sessionOk: boolean;
  until: string;
  maxContinues: number;
  /** Continuations already forced this sleep. */
  count: number;
  lastHash: string | null;
  /** The last assistant message. */
  message: string;
  stopHookActive: boolean;
  permissionMode: unknown;
  /** The host paused this manager for today's budget (mod state `dropPrompts`): a continuation would spend past it. */
  budgetPaused?: boolean;
}
export type StopDecision =
  | { decision: "allow"; rule: "sleep:off" | "sleep:done" | "sleep:plan" | "sleep:idle" | "sleep:cap" | "sleep:budget" }
  | { decision: "block"; reason: string; nextCount: number; hash: string };

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const hasMarker = (message: string) => message.split(/\r?\n/).some((l) => l.trim() === SLEEP_DONE_MARKER);

/** Stop hook while asleep: block (continue) until a budget pause, the report marker, plan mode, an idle repeat, or the cap. Pure. */
export function stopDecision(i: StopInput): StopDecision {
  if (!i.asleep || !i.sessionOk) return { decision: "allow", rule: "sleep:off" };
  if (i.budgetPaused) return { decision: "allow", rule: "sleep:budget" };
  if (hasMarker(i.message)) return { decision: "allow", rule: "sleep:done" };
  if (i.permissionMode === PLAN_MODE) return { decision: "allow", rule: "sleep:plan" };
  const hash = hashOf(i.message);
  if (i.stopHookActive && hash === i.lastHash) return { decision: "allow", rule: "sleep:idle" };
  if (i.count >= i.maxContinues) return { decision: "allow", rule: "sleep:cap" };
  const n = i.count + 1;
  return {
    decision: "block", nextCount: n, hash,
    reason: `claude-manager sleep mode: the owner is asleep until ${clockOf(i.until)} (continuation ${n} of ${i.maxContinues}). ` +
      `Continue the remaining tasks. When everything is done, or the rest needs the owner, write your sleep report and end it with the line ${SLEEP_DONE_MARKER}.`,
  };
}

/** SessionStart/UserPromptSubmit `additionalContext`: owner-asleep guidance, the ended notice after `until`, else null. */
export function sleepContext(snap: PolicySnapshot, now: Date, roots: string[]): string | null {
  if (!inSleepProject(snap, roots)) return null;
  const at = clockOf(snap.sleep!.until);
  if (!asleepAt(snap, now, roots)) return `Sleep mode ended at ${at}. Tell the owner to run "claude-manager sleep off" to restore prompts.`;
  return `claude-manager sleep mode: the owner is asleep until ${at} and will not answer. Decide yourself and keep working. ` +
    "Prefer reversible steps (branches, commits, no destructive commands). Record each decision and each " +
    'owner-only action you could not do under "Queued for the owner" (exact command and why). When everything is done, or ' +
    `the rest needs the owner, write your sleep report and end it with the line ${SLEEP_DONE_MARKER}.`;
}
