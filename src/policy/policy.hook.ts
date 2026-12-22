import { devNull } from "node:os";
import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { hidden } from "../machine/process.group.ts";
import { basename, resolve } from "node:path";
import { wrapHook } from "../install/hook.command.form.ts";
import { liveExecPath } from "../install/live.binary.ts";
import type { ExtraHook, HookGroup } from "../install/settings.hooks.ts";
import { conflict } from "./policy.service.ts";

/**
 * Tools the hook sees: those with a cell, plus the worker heartbeat.
 * `mcp__.*` puts the matcher on Claude Code's regex path, which is unanchored (`RegExp.test`), so it is wrapped in
 * `^(…)$`: unanchored, `Write` would also spawn the hook for `TodoWrite` (code.claude.com/docs/en/hooks, Matcher patterns).
 * `Monitor` and `PowerShell` run a `command` like Bash (policy.eval.ts SHELL_TOOLS); a `Bash` matcher alone does not
 * decide a Monitor call (hooks docs, checked 2026-11-29: its allow has no effect there; match Monitor itself).
 */
export const HOOK_MATCHER =
  "^(Read|Grep|Glob|LSP|Edit|Write|NotebookEdit|Bash|Monitor|PowerShell|WebFetch|WebSearch|Agent|SendMessage|TaskStop|CronCreate|ScheduleWakeup|RemoteTrigger|mcp__.*)$";
export const HOOK_ARGS: readonly string[] = ["hook", "pre-tool-use"];
export const HOOK_TIMEOUT_SECONDS = 5;

/** Env opt-in for a source-run hook (same as `--dev-hook`). */
export const DEV_POLICY_ENV = "CLAUDE_MANAGER_DEV_POLICY";
export const SOURCE_HOOK_ERROR =
  "the permission policy hook must run from the installed binary; install claude-manager or pass --dev-hook for development";
/**
 * Bun flags for a dev hook: Claude Code runs hooks in the project dir, and bun would load that dir's `bunfig.toml`
 * (`preload` runs code) and `.env`, which workers can edit. The compiled binary disables both at build time.
 */
const DEV_BUN_FLAGS = [`--config=${devNull}`, "--no-env-file"];

const isBun = (execPath: string) => /^bun(?:\.exe)?$/i.test(basename(execPath));
/** Dev opt-in: the `--dev-hook` flag or the env var; tests set the env var in `useTempHome`. */
export const devHookAllowed = (flag = false) => flag || process.env[DEV_POLICY_ENV] === "1";

/** Where the running process executes from: the compiled binary, or bun running the source. */
export const hookSource = (execPath = process.execPath): "binary" | "source" => (isBun(execPath) ? "source" : "binary");

/** True when a hook can be registered from this process (binary, or the dev opt-in env); the same test `hookCommand` enforces. */
export const canApplyHook = (): boolean => hookSource() === "binary" || devHookAllowed();

/**
 * Hook command for the running process (§2.4), always absolute and exec form (no shell, no PATH lookup).
 * Compiled binary: `/usr/bin/env -u … <live binary> hook pre-tool-use`, on Windows `cmd.exe /d /s /v:off /c set … "<live binary>" hook pre-tool-use`
 * (or `<binary>` before the first install; hook.command.form.ts). From source: 409 unless the dev opt-in (`devHook` = `--dev-hook`), then
 * `<bun> --config=<os.devNull> --no-env-file <abs src/cli.ts> hook pre-tool-use`. Doctor reports a source hook as FAIL:
 * whoever can edit the checkout can change its decisions.
 */
export function hookCommand(execPath = process.execPath, devHook = false, tail: readonly string[] = HOOK_ARGS): { command: string; args: string[] } {
  // The live copy, not `execPath`: a rebuilt dist/claude-manager must never become the owner's hook (live.binary.ts).
  if (hookSource(execPath) === "binary") {
    const bin = liveExecPath(execPath);
    return tail[0] === "hook" ? wrapHook(bin, [...tail]) : { command: bin, args: [...tail] }; // `host` and `mcp` are no hooks
  }
  if (!devHookAllowed(devHook)) conflict(SOURCE_HOOK_ERROR);
  return { command: execPath, args: [...DEV_BUN_FLAGS, resolve(import.meta.dir, "..", "cli.ts"), ...tail] };
}

/**
 * The PreToolUse hook group registered in settings. On Windows a hook that fails to start (its cmd.exe wrapper,
 * hook.command.form.ts) must block, not let the call through: `onFailure` needs Claude Code 2.1.295, below the floor
 * this project supports (MIN_CLAUDE, host/health.context.ts). Elsewhere the group stays as it was written before.
 */
export function hookGroup(execPath?: string, devHook?: boolean, platform: string = process.platform): HookGroup {
  const { command, args } = hookCommand(execPath, devHook);
  const onFailure = platform === "win32" ? { onFailure: "block" as const } : {};
  return { matcher: HOOK_MATCHER, hooks: [{ type: "command", command, args, timeout: HOOK_TIMEOUT_SECONDS, ...onFailure }] };
}

export const SLEEP_HOOK_ARGS: readonly string[] = ["hook", "sleep"];
export const MESSAGE_LOCK_HOOK_ARGS: readonly string[] = ["hook", "message-lock"];
export const SLEEP_ASK_MATCHER = "^AskUserQuestion$";

/**
 * The match-all PreToolUse group for the message-turn lock (T-954): no matcher, so it sees every tool, also Workflow,
 * Skill, ToolSearch, EnterWorktree and tools the future adds. It only checks the lock and prints nothing without one, so
 * a normal tool call costs one short process. The main group's matcher is unchanged: the other policy checks see the
 * same tools as before.
 */
export function messageLockHook(execPath?: string, devHook?: boolean): ExtraHook {
  const { command, args } = hookCommand(execPath, devHook, MESSAGE_LOCK_HOOK_ARGS);
  return { event: "PreToolUse", group: { hooks: [{ type: "command", command, args, timeout: HOOK_TIMEOUT_SECONDS }] } };
}

/** Records owner orders (hook.prompt.ts); installed only while protection is on. Async: it never blocks the prompt. */
export function promptHook(execPath?: string, devHook?: boolean): ExtraHook {
  const { command, args } = hookCommand(execPath, devHook, ["hook", "user-prompt-submit"]);
  return { event: "UserPromptSubmit", group: { hooks: [{ type: "command", command, args, timeout: HOOK_TIMEOUT_SECONDS, async: true }] } };
}

/** The sleep-mode groups: Stop, SessionStart (all sources), UserPromptSubmit; with protection on (`guard`) the AskUserQuestion guard. */
export function sleepHooks(execPath?: string, devHook?: boolean, guard = true): ExtraHook[] {
  const { command, args } = hookCommand(execPath, devHook, SLEEP_HOOK_ARGS);
  const hooks = () => [{ type: "command" as const, command, args: [...args], timeout: HOOK_TIMEOUT_SECONDS }];
  return [
    ...(guard ? [{ event: "PreToolUse" as const, group: { matcher: SLEEP_ASK_MATCHER, hooks: hooks() } }] : []),
    { event: "Stop", group: { hooks: hooks() } },
    { event: "SessionStart", group: { hooks: hooks() } },
    { event: "UserPromptSubmit", group: { hooks: hooks() } },
  ];
}

/** Same budget as the host's read (claude.update.ts): a cold `--version` can take seconds. */
const CLAUDE_VERSION_TIMEOUT_MS = 15_000;
export const SEMVER_RE = /(\d+)\.(\d+)\.(\d+)/;

/** `<the one resolved claude> --version` stdout (claude.bin.ts); null when it isn't found. Other spawn errors throw with context. */
async function runClaudeVersion(): Promise<string | null> {
  const bin = resolveClaudeBin();
  if (!bin.found) return null;
  try {
    const proc = Bun.spawn([bin.path, "--version"], { stdout: "pipe", stderr: "ignore", timeout: CLAUDE_VERSION_TIMEOUT_MS, ...hidden() });
    const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return out;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${bin.path} --version: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Whether the installed Claude Code is at least `min` (x.y.z). `ok` is null when the version is unknown (not installed,
 * timed out, unparsable). `run` is injectable so tests never spawn a process.
 */
export async function claudeVersionAtLeast(min: string, run: () => Promise<string | null> = runClaudeVersion) {
  const version = SEMVER_RE.exec((await run()) ?? "")?.slice(1).map(Number);
  const want = SEMVER_RE.exec(min)?.slice(1).map(Number);
  if (!want) throw new Error(`claudeVersionAtLeast: bad minimum version "${min}"`);
  if (!version) return { ok: null, version: null };
  const diff = version.map((n, i) => n - want[i]!).find((d) => d !== 0) ?? 0;
  return { ok: diff >= 0, version: version.join(".") };
}
