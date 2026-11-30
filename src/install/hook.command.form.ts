import { existsSync } from "node:fs";
import { CliError } from "../cli.error.ts";

// The command form of an installed hook. Bun reads BUN_BE_BUN (the binary becomes the `bun` CLI) and BUN_OPTIONS
// (`--preload` runs code) before any of our code, and has no build switch for either (its docs and the pinned 1.4.2,
// checked 2026-11-30), so `env` removes them first. Hooks inherit them from a repo's `.claude/settings.json`.

interface Command { command?: string; args?: string[] }

const ENV_BIN = "/usr/bin/env";
/** Read by Bun's startup, so they can't be handled in the binary. */
const STRIPPED = ["BUN_BE_BUN", "BUN_OPTIONS"];
const NICE = ["/usr/bin/nice", "-n", "0"] as const;

/** The installed form of a compiled binary's hook command. Windows has no `env`: the plain form stays (docs/policy.md). */
export function wrapHook(command: string, args: string[], platform: string = process.platform): { command: string; args: string[] } {
  if (platform === "win32") return { command, args };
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
  if (h.command !== ENV_BIN || !Array.isArray(h.args)) return h;
  let i = 0;
  while (h.args[i] === "-u") i += 2;
  if (i > 0 && NICE.every((w, n) => h.args![i + n] === w)) i += NICE.length;
  return i > 0 && h.args[i] ? { ...h, command: h.args[i], args: h.args.slice(i + 1) } : h;
}

/** True for the plain form of a command that would be wrapped today. */
export const isPlainHook = (h: Command, platform: string = process.platform): boolean => platform !== "win32" && unwrapHook(h) === h;

/** `group` with every hook in its plain form, to compare groups written by different versions. */
export function plainGroup(group: unknown): unknown {
  const hooks = (group as { hooks?: unknown } | null)?.hooks;
  return Array.isArray(hooks) ? { ...(group as object), hooks: hooks.map((h) => (h && typeof h === "object" ? unwrapHook(h as Command) : h)) } : group;
}
