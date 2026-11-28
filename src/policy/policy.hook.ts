import { basename, resolve } from "node:path";
import type { HookGroup } from "../install/settings.lists.ts";
import { conflict } from "./policy.service.ts";

/**
 * Tools the hook sees (§2.4). Read tools are included so read cells (and the secret floor on Read) are enforced.
 * `mcp__.*` puts the matcher on Claude Code's regex path, which is unanchored (`RegExp.test`), so it is wrapped in
 * `^(…)$`: unanchored, `Write` would also spawn the hook for `TodoWrite` (code.claude.com/docs/en/hooks, Matcher patterns).
 */
export const HOOK_MATCHER = "^(Read|Grep|Glob|LSP|Edit|Write|NotebookEdit|Bash|WebFetch|WebSearch|Agent|SendMessage|TaskStop|mcp__.*)$";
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
const DEV_BUN_FLAGS = ["--config=/dev/null", "--no-env-file"];

const isBun = (execPath: string) => /^bun(?:\.exe)?$/i.test(basename(execPath));
/** Dev opt-in: the `--dev-hook` flag or the env var; tests set the env var in `useTempHome`. */
export const devHookAllowed = (flag = false) => flag || process.env[DEV_POLICY_ENV] === "1";

/** Where the running process executes from: the compiled binary, or bun running the source. */
export const hookSource = (execPath = process.execPath): "binary" | "source" => (isBun(execPath) ? "source" : "binary");

/** True when a hook can be registered from this process (binary, or the dev opt-in env); the same test `hookCommand` enforces. */
export const canApplyHook = (): boolean => hookSource() === "binary" || devHookAllowed();

/**
 * Hook command for the running process (§2.4), always absolute and exec form (no shell, no PATH lookup).
 * Compiled binary: `<binary> hook pre-tool-use`. From source: 409 unless the dev opt-in (`devHook` = `--dev-hook`), then
 * `<bun> --config=/dev/null --no-env-file <abs src/cli.ts> hook pre-tool-use`. Doctor reports a source hook as FAIL:
 * whoever can edit the checkout can change its decisions.
 */
export function hookCommand(execPath = process.execPath, devHook = false): { command: string; args: string[] } {
  if (hookSource(execPath) === "binary") return { command: execPath, args: [...HOOK_ARGS] };
  if (!devHookAllowed(devHook)) conflict(SOURCE_HOOK_ERROR);
  return { command: execPath, args: [...DEV_BUN_FLAGS, resolve(import.meta.dir, "..", "cli.ts"), ...HOOK_ARGS] };
}

/** The PreToolUse hook group registered in settings. */
export function hookGroup(execPath?: string, devHook?: boolean): HookGroup {
  const { command, args } = hookCommand(execPath, devHook);
  return { matcher: HOOK_MATCHER, hooks: [{ type: "command", command, args, timeout: HOOK_TIMEOUT_SECONDS }] };
}
