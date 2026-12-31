import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { safeStat } from "./fs.safe.ts";
import { claudeArgv, withClaudeDir } from "../claude/claude.bin.ts";
import { isAbsolute, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { DEFAULT_DIVISION_ID, divisionAgentName } from "../config/config.divisions.ts";
import type { Config } from "../config/config.store.ts";
import { divisionForStart } from "../divisions/divisions.service.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import { hookCommand } from "../policy/policy.hook.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import { MODE_TEXT, modeOf } from "../policy/preset.builtin.ts";
import { chatArgv } from "./chat.argv.ts";
import type { UiEvent } from "./chat.events.ts";
import { USER_MESSAGE_MAX_BYTES, type Exit } from "./chat.process.ts";
import { HOST_AGENT_ENV, HOST_SESSION_ENV } from "./host.owned.ts";
import { ensureHostDir, hostDir } from "./host.paths.ts";
import type { CutBy, ExitReason, ManagerRecord, ManagerStatus } from "./host.types.ts";
import type { LiveChild, ModLaunch } from "./manager.types.ts";
import { projectKeyOf } from "./pins.ts";
import { SESSION_NAME_ENV, SESSION_NAME_ID_ENV } from "./session.name.ts";

/** Main agent of a new manager. */
export const DEFAULT_AGENT = "manager";
/**
 * Agent a new manager starts as: `agent` as given, else the `<id>-manager` of `division` (error listing the ids when unknown),
 * else the division set as default for `cwd`. Undefined = the host's DEFAULT_AGENT.
 */
export function resolveStartAgent(config: Config, o: { agent?: string; division?: string; cwd: string }): string | undefined {
  if (o.agent && o.division) throw new CliError("--agent and --division cannot be combined");
  if (o.agent) return o.agent;
  const id = divisionForStart(config, o);
  return id && id !== DEFAULT_DIVISION_ID ? divisionAgentName(id) : undefined;
}

/** The bare `claude` name: resolved at each spawn by src/claude/claude.bin.ts. */
export { DEFAULT_CLAUDE_BIN } from "../claude/claude.bin.ts";

/** Per-manager MCP config (dir 0700, file 0600). */
export const mcpConfigPath = (id: string) => join(hostDir(), "mcp", `${id}.json`);
const MCP_ARGS = (id: string) => ["mcp", "serve", "--manager", id];

/** This binary (or the dev opt-in source run, same rule as the policy hook) running `mcp serve --manager <id>`. */
export const defaultMcpServer = (id: string) => hookCommand(process.execPath, false, MCP_ARGS(id));

/** Writes the `cm` MCP server config for one manager and returns its path. */
export function writeMcpConfig(id: string, server: (id: string) => { command: string; args: string[] } = defaultMcpServer): string {
  const path = mcpConfigPath(id);
  try {
    ensureHostDir();
    const dir = join(hostDir(), "mcp");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const { command, args } = server(id);
    writeFileSync(path, JSON.stringify({ mcpServers: { cm: { command, args } } }), { mode: 0o600 });
    chmodSync(path, 0o600); // the create mode doesn't apply to an existing file
  } catch (err) {
    throw new Error(`write MCP config for manager ${id} at ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  return path;
}

/** Records where Claude Code wrote the session once it exists; true when `rec` changed (the caller persists). */
export function adoptTranscript(rec: ManagerRecord, find: (sessionId: string) => string | null = findTranscript): boolean {
  if (rec.transcriptPath !== null) return false;
  rec.transcriptPath = find(rec.sessionId ?? rec.id);
  return rec.transcriptPath !== null;
}

/** Modes the owner may switch to: every Claude Code mode. `bypassPermissions` lifts the approval gate, so the GUI asks first; Claude Code refuses it when settings disable it. */
export const SETTABLE_MODES: readonly PermissionMode[] = ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"];
/** Why bypass needs a confirm. */
export const BYPASS_RISK = "Runs every command and edit without asking.";
/** The notice a chat shows when Claude Code started it without the bypass it was asked for (disabled by settings). */
export const BYPASS_FALLBACK_NOTICE = "Bypass permissions is turned off in your Claude Code settings, so this chat went back to Ask first.";

/**
 * A chat kept in bypass whose new child reports another mode in its init (it was started in `usableMode`, or Claude Code
 * ignored the bypass because settings disable it): the chat keeps that mode instead of failing. Returns the notice to show,
 * or null. Only init counts: a live switch publishes its own `mode` event before the record changes.
 */
export function bypassFallback(rec: ManagerRecord, e: UiEvent): string | null {
  if (rec.permissionMode !== "bypassPermissions" || e.type !== "meta" || !e.permissionMode || e.permissionMode === "bypassPermissions") return null;
  rec.permissionMode = modeOf(e.permissionMode) ?? "default";
  return rec.permissionMode === "default" ? BYPASS_FALLBACK_NOTICE : `Bypass permissions can't be used on this computer, so this chat went to ${MODE_TEXT[rec.permissionMode].label}.`;
}

/** CLI-side mode changes kept as the owner's pick: bypass only ever comes from the owner's own GUI choice, never from the CLI. */
const ADOPTED_MODES: readonly PermissionMode[] = SETTABLE_MODES.filter((m) => m !== "bypassPermissions");

const AGENT_TOOLS = new Set(["Agent", "Task"]);

/** Updates the record and the live child for one UI event. True when the record gained its transcript path (persist). */
export function applyEvent(
  rec: ManagerRecord, live: LiveChild, e: UiEvent, now: Date, o: { log: (line: string) => void; find?: (id: string) => string | null },
): boolean {
  rec.lastEventAt = now.toISOString();
  // A silent background worker is still kept alive: the reaper also checks its heartbeat (`WorkerRegistry.busy`).
  live.activeAt = now.getTime();
  if (e.type === "message") for (const t of e.toolUses) if (AGENT_TOOLS.has(t.name)) live.agents.add(t.id);
  if (e.type === "tool_result") live.agents.delete(e.toolUseId);
  // A new turn really started: an earlier interrupt no longer explains how this child ends. Not on a child the SIGINT
  // fallback is ending (a turn it starts before dying does not make the owner's interrupt a host cut), and not at the send.
  if (e.type === "lifecycle" && e.state === "started") Object.assign(live, { turnOpen: true }, live.child.signalled ? {} : { interruptBy: undefined });
  if (e.type === "turn_end") {
    live.turnOpen = false;
    if (live.interruptBy) e.cut = live.interruptBy; // the turn's interrupted marker names who did it (turn.error.classify.ts)
  }
  let moved = false;
  // Drive reads the owner's stop from the record: the ring holds a copy made before `cut` was set. A message turn leaves it as it was.
  const stopped = e.type === "turn_end" && e.cut?.by === "owner";
  if (e.type === "turn_end" && (stopped || !live.message) && stopped !== !!rec.ownerStopHeld) {
    rec.ownerStopHeld = stopped || undefined;
    moved = true;
  }
  if (e.type === "turn_end" && !live.message && rec.hostStopHeld) {
    delete rec.hostStopHeld;
    moved = true;
  }
  if (e.type === "meta" && e.claudeVersion) rec.claudeVersion = e.claudeVersion;
  if (e.type === "meta" && e.sessionId && e.sessionId !== (rec.sessionId ?? rec.id)) {
    // `/clear` (or a resume under another id) starts a new Claude session: resume and the transcript follow it, the record id stays.
    o.log(`manager ${rec.id}: claude runs session ${e.sessionId} instead`);
    const { [e.sessionId]: _back, ...past } = { ...rec.pastSessions, [rec.sessionId ?? rec.id]: now.toISOString() };
    Object.assign(rec, { sessionId: e.sessionId, transcriptPath: null, pastSessions: past });
    moved = true;
  }
  // The CLI's own mode changes (Shift+Tab in a terminal, an "Always" that sets a mode) are the owner's pick now: the next spawn keeps them.
  // Not while "Don't ask" is lent for one task: the mode he chose is what the chat goes back to.
  if (e.type === "mode" && !rec.modeTask && ADOPTED_MODES.includes(e.permissionMode as PermissionMode) && rec.permissionMode !== e.permissionMode) {
    rec.permissionMode = e.permissionMode as PermissionMode;
    moved = true;
  }
  return ((e.type === "meta" || e.type === "turn_end") && adoptTranscript(rec, o.find)) || moved;
}

/** 400 over the chat child's message limit, checked before anything is spawned. */
export function checkMessage(text: string, what: string): void {
  const bytes = Buffer.byteLength(text);
  if (bytes > USER_MESSAGE_MAX_BYTES) throw new CliError(`${what} is ${bytes} bytes; the limit is ${USER_MESSAGE_MAX_BYTES}`);
}

const DETAIL_MAX = 200;

/** The stored reason of a child an interrupt's SIGINT ended: only the owner's own interrupt is `owner`; the budget's is `budget`, any other `cut`. */
export const interruptReason = (cut: CutBy | undefined): ExitReason => (cut?.by === "owner" ? "owner" : cut?.by === "budget" ? "budget" : "cut");

/**
 * The record's `exit` and next status after a child ended. Our own stop (or an interrupt's SIGINT) suspends; anything
 * else is `exited` as `crash` / `bg-session` / `missing-transcript` until crash recovery reclassifies it. `cut` = who
 * interrupted the child's turn (kept on the record, so the marker says a rule or a person). Pure.
 */
export function exitRecord(exit: Exit, stopReason: ExitReason | null, at: Date, cut?: CutBy): { status: ManagerStatus; record: NonNullable<ManagerRecord["exit"]> } {
  const stopped = stopReason ?? (exit.reason === "interrupted" ? interruptReason(cut) : null);
  const firstErr = exit.stderrTail.trim().split("\n")[0] ?? "";
  return {
    status: stopped ? "suspended" : "exited",
    record: {
      code: exit.code, signal: exit.signal, at: at.toISOString(),
      reason: stopped ?? (exit.reason === "bg-session" || exit.reason === "missing-transcript" ? exit.reason : "crash"),
      detail: (firstErr ? `${exit.reason}: ${firstErr}` : exit.reason).slice(0, DETAIL_MAX),
      ...(cut && stopped ? { cut } : {}),
    },
  };
}

/** How a child starts: a new session, a resume of its own, or a fork of session `from` under the manager's id. */
export type LaunchMode = "new" | "resume" | { fork: string };

/**
 * The full child command and env for a new, resumed or forked manager session (PLAN/10 §5.1). `model` wins over the
 * agent's frontmatter (PLAN/14 S5). `connEnv` applies the picked Claude connection to the base and mod env, last, so nothing overrides it. `maxBudgetUsd` is the chat-only print-mode cap; 0 or less is a 409 (the budget gate
 * normally refuses first, this is the backstop).
 */
export function childLaunch(
  o: {
    claudeBin: string[]; id: string; /** The live Claude session when it is not `id` (after `/clear`). */ sessionId?: string; agent: string; mode: LaunchMode; mcpConfig: string; env: Record<string, string | undefined>; addDirs?: string[];
    model?: string; effort?: string; mod?: ModLaunch | null; maxBudgetUsd?: number | null;
    /** The picked connection applied to the env (`RegistryConnection.connEnv`); unset = the env as is. */
    connEnv?: (env: Record<string, string | undefined>) => Record<string, string | undefined>;
    /** `--settings` JSON for this spawn (sleep scope "managers": `sleepSpawnSettings`). */
    settingsJson?: string;
    /** The active preset's mode; undefined = no flag, Claude Code's own default. */
    permissionMode?: PermissionMode;
    /** The generated session name (`recordSessionName`): `--name` on a new session or fork, and the env for the SessionStart hook, which names a resumed session only when it has no name yet. */
    name?: string;
  },
): { cmd: string[]; env: Record<string, string | undefined> } {
  if (o.maxBudgetUsd != null && o.maxBudgetUsd <= 0) throw new CliError(`manager ${o.id} has no budget left today`, 1, "conflict");
  const base = { permissionMode: o.permissionMode, agent: o.agent, model: o.model, effort: o.effort, mcpConfig: o.mcpConfig, addDirs: o.addDirs, pluginDir: o.mod?.pluginDir, settingsJson: o.settingsJson };
  const name = o.mode === "resume" ? undefined : o.name;
  const argv = typeof o.mode === "object" ? chatArgv({ ...base, name, id: o.mode.fork, mode: "fork", forkId: o.id }) : chatArgv({ ...base, name, id: o.sessionId ?? o.id, mode: o.mode });
  if (o.maxBudgetUsd != null) argv.push("--max-budget-usd", o.maxBudgetUsd.toFixed(MAX_BUDGET_DIGITS));
  const bin = claudeArgv(o.claudeBin);
  return { cmd: [...bin, ...argv], env: withClaudeDir(bin[0]!, { ...(o.connEnv ?? ((e) => e))({ ...TODO_TOOLS_DEFAULT, ...o.env, ...o.mod?.env }), [HOST_SESSION_ENV]: o.id, [HOST_AGENT_ENV]: o.agent, ...(o.name ? { [SESSION_NAME_ENV]: o.name, [SESSION_NAME_ID_ENV]: typeof o.mode === "object" ? o.id : o.sessionId ?? o.id } : {}) }) };
}

const MAX_BUDGET_DIGITS = 4;

/**
 * Claude Code leaves TaskCreate out on some models unless this is set; the manager prompt and the task mirror rely on it.
 * Placed first in a manager's env so a value the owner set himself (even "0") wins.
 */
export const TODO_TOOLS_DEFAULT: Record<string, string> = { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" };

/** A fresh `starting` record (unpinned, no child yet). A caller that has the state passes `projectKey: keyFor(state, cwd)`. */
export function newRecord(o: Pick<ManagerRecord, "id" | "cwd" | "agent"> & { projectKey?: string; forkedFrom?: string; model?: string; effort?: string; unattended?: boolean; workspace?: true }, now: Date): ManagerRecord {
  const key = o.projectKey ?? projectKeyOf(o.cwd);
  return {
    ...o, projectKey: key, brainKey: key, mode: "chat", pinned: false, transcriptPath: null, createdAt: now.toISOString(),
    lastEventAt: null, pid: null, exit: null, restarts: [], status: "starting",
  };
}

/** The refusal for a cwd that never answers; only macOS has privacy prompts, so only macOS is told about one. */
export const cwdUnavailableText = (cwd: string, platform: NodeJS.Platform = process.platform): string =>
  `manager cwd did not answer (${platform === "darwin" ? "a disconnected drive, or a macOS privacy prompt waiting" : "a disconnected drive or an unreachable network share"}): ${cwd}`;

/** 400 for a cwd that cannot be a folder by its shape alone (relative, a NUL byte); no filesystem look, so it never waits. */
export function checkCwdShape(cwd: string): void {
  if (!isAbsolute(cwd) || cwd.includes("\0")) throw new CliError(`manager cwd must be an absolute path to an existing directory: ${cwd}`);
}

/** 400 unless `cwd` is an absolute path to an existing directory; looked at through fs.safe, so a folder that never answers is refused. */
export async function checkCwd(cwd: string): Promise<void> {
  checkCwdShape(cwd);
  const st = await safeStat(cwd);
  if (st && !st.ok && st.reason === "unavailable") throw new CliError(cwdUnavailableText(cwd));
  if (!st?.ok || st.value.kind !== "dir") throw new CliError(`manager cwd must be an absolute path to an existing directory: ${cwd}`);
}

const CRASHES: readonly (ExitReason | undefined)[] = ["crash", "crash-unsafe", "crash-loop"];
const sys = (kind: SystemEvent["kind"], text: string): SystemEvent => ({ type: "system", kind, text });
type SystemEvent = Extract<UiEvent, { type: "system" }>;

/** Chat notes for a resume: vault restore, a fresh session after a missing transcript, the crash it follows (N of `crashMax` in the window) or a host restart. Pure. */
export function resumeNotes(o: { restored: boolean; was: ExitReason | undefined; crashes: number; crashMax: number; fresh?: boolean }): SystemEvent[] {
  const out: SystemEvent[] = [];
  if (o.fresh) out.push(sys("restarted", "Claude Code had no conversation for this manager; restarted it with the project brain"));
  if (o.restored) out.push(sys("restored", "Restored from vault"));
  if (CRASHES.includes(o.was)) out.push(sys("restarted", `Restarted after crash · ${o.crashes}/${o.crashMax}`));
  if (o.was === "host-restart") out.push(sys("host-restart", "Host restarted"));
  return out;
}
