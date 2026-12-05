import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { CliError } from "../cli.error.ts";

// The command form of an installed hook. Bun reads BUN_BE_BUN (the binary becomes the `bun` CLI) and BUN_OPTIONS
// (`--preload` runs code) before any of our code, and has no build switch for either (its docs and the pinned 1.4.2,
// checked 2026-11-30), so `env` removes them first. Hooks inherit them from a repo's `.claude/settings.json`.
//
// Windows has no `env`, so cmd.exe clears them (spike S5): `cmd /d /s /v:off /c set BUN_OPTIONS=& set BUN_BE_BUN=& "<exe>" …`.
// Why this shape (code.claude.com/docs/en/hooks, "Exec form and shell form", checked 2026-12-05):
// - Exec form (`args` set) spawns `command` directly on every platform: no Git Bash and no PowerShell, so the one string
//   works whichever shell Claude Code would pick. Shell form would need two spellings (bash eats `\`, PowerShell needs `&`).
// - Claude Code 2.1.337 spawns exec-form hooks without windowsVerbatimArguments, so each arg reaches cmd.exe with the
//   standard (MSVCRT) quoting: an arg is wrapped in "…" only when it has a space, and an inner `"` becomes `\"`, which cmd
//   can't read. So no arg holds a quote: the exe path is its own arg (quoted by the spawn when it has a space), the
//   `set X=&` words have no space before `&` (a space would set X to " "). With /s cmd strips quotes only from a line
//   that starts with one, and this one starts with `set`; /d skips AutoRun; /v:off keeps `!` literal.
// - A hook that fails to start blocks the call (`onFailure: "block"`, policy.hook.ts), so a spawn that quotes differently
//   fails closed.

interface Command { command?: string; args?: string[] }

const ENV_BIN = "/usr/bin/env";
/** Read by Bun's startup, so they can't be handled in the binary. */
const STRIPPED = ["BUN_BE_BUN", "BUN_OPTIONS"];
const NICE = ["/usr/bin/nice", "-n", "0"] as const;
const CMD_FLAGS = ["/d", "/s", "/v:off", "/c"] as const;
/** cmd.exe clears each variable: `set BUN_OPTIONS=&` then `set BUN_BE_BUN=&`. */
const CMD_CLEAR = ["set", "BUN_OPTIONS=&", "set", "BUN_BE_BUN=&"] as const;
const CMD_PREFIX: readonly string[] = [...CMD_FLAGS, ...CMD_CLEAR];
/** Characters cmd.exe would read in an unquoted exe path (`%` even in a quoted one). */
const CMD_UNSAFE = /["%&|<>^;,=]/;

/** cmd.exe by absolute path, so a project's PATH can't put another one first. */
export const cmdExe = (systemRoot: string = process.env.SystemRoot ?? "C:\\Windows") => win32.join(systemRoot, "System32", "cmd.exe");
const isCmdExe = (c: string) => /^[a-z]:\\(?:[^\\]+\\)*system32\\cmd\.exe$/i.test(c);

/** The Windows form above; refuses an exe path cmd.exe would misread. */
function wrapWindows(command: string, args: string[]): { command: string; args: string[] } {
  if (CMD_UNSAFE.test(command) || !win32.isAbsolute(command)) {
    throw new CliError(`the hooks can't run from "${command}": it must be an absolute path without any of " % & | < > ^ ; , =. Use another folder (CLAUDE_MANAGER_HOME)`);
  }
  return { command: cmdExe(), args: [...CMD_PREFIX, command, ...args] };
}

/** The installed form of a compiled binary's hook command: `env -u …` on macOS and Linux, the cmd.exe wrapper on Windows. */
export function wrapHook(command: string, args: string[], platform: string = process.platform): { command: string; args: string[] } {
  if (platform === "win32") return wrapWindows(command, args);
  let run = [command, ...args];
  if (command.includes("=")) {
    // `env` would read such a path as an assignment, and the hook would exit 127: no decision, silently. `nice -n 0`
    // changes nothing and runs its operand as it is; absolute, because a project can set PATH.
    if (!existsSync(NICE[0])) throw new CliError(`the hooks can't run from "${command}": its path has a "=" and this system has no ${NICE[0]}. Use a path without "=" (CLAUDE_MANAGER_HOME)`);
    run = [...NICE, ...run];
  }
  return { command: ENV_BIN, args: [...STRIPPED.flatMap((v) => ["-u", v]), ...run] };
}

/** What a hook command runs, in the form above or the plain one (2.2.0, Windows, a dev run): the program and its args. */
export function unwrapHook<T extends Command>(h: T): T {
  if (!Array.isArray(h.args)) return h;
  if (typeof h.command === "string" && isCmdExe(h.command)) {
    const n = CMD_PREFIX.length;
    return CMD_PREFIX.every((w, i) => h.args![i] === w) && h.args[n] ? { ...h, command: h.args[n], args: h.args.slice(n + 1) } : h;
  }
  if (h.command !== ENV_BIN) return h;
  let i = 0;
  while (h.args[i] === "-u") i += 2;
  if (i > 0 && NICE.every((w, n) => h.args![i + n] === w)) i += NICE.length;
  return i > 0 && h.args[i] ? { ...h, command: h.args[i], args: h.args.slice(i + 1) } : h;
}

/** True for the plain form of a command that would be wrapped today. */
export const isPlainHook = (h: Command): boolean => unwrapHook(h) === h;

/** A hook in its plain form, without `onFailure` (only the Windows form has it): what older versions wrote. */
function plainHook(h: unknown): unknown {
  if (!h || typeof h !== "object") return h;
  const { onFailure: _, ...rest } = unwrapHook(h as Command & { onFailure?: unknown });
  return rest;
}

/** `group` with every hook in its plain form, to compare groups written by different versions. */
export function plainGroup(group: unknown): unknown {
  const hooks = (group as { hooks?: unknown } | null)?.hooks;
  return Array.isArray(hooks) ? { ...(group as object), hooks: hooks.map(plainHook) } : group;
}
