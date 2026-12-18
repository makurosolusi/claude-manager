import { existsSync } from "node:fs";
import { join } from "node:path";
import { liveBinPath } from "../install/live.binary.ts";
import { isCompiledBinary } from "../update/compiled.binary.ts";

/** `p` as one POSIX shell word. */
export const quote = (p: string) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", `'\\''`)}'`);

/** The words of a command that works without PATH: the live binary, else this binary, else this checkout's source. */
export function cliParts(): string[] {
  if (existsSync(liveBinPath())) return [liveBinPath()];
  return isCompiledBinary() ? [process.execPath] : [process.execPath, join(import.meta.dir, "..", "cli.ts")];
}

/** `cliParts` as one POSIX shell command. */
export const absoluteCli = (): string => cliParts().map(quote).join(" ");

/** How to call claude-manager here: the plain name when it is on PATH, else the absolute command. */
export const cliName = (): string => (Bun.which("claude-manager") ? "claude-manager" : absoluteCli());
