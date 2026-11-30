import { existsSync } from "node:fs";
import { join } from "node:path";
import { liveBinPath } from "../install/live.binary.ts";
import { isCompiledBinary } from "../update/update.service.ts";

const quote = (p: string) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", `'\\''`)}'`);

/** A command that works without PATH: the live binary, else this binary, else this checkout's source. */
export function absoluteCli(): string {
  if (existsSync(liveBinPath())) return quote(liveBinPath());
  return isCompiledBinary() ? quote(process.execPath) : `${quote(process.execPath)} ${quote(join(import.meta.dir, "..", "cli.ts"))}`;
}

/** How to call claude-manager here: the plain name when it is on PATH, else the absolute command. */
export const cliName = (): string => (Bun.which("claude-manager") ? "claude-manager" : absoluteCli());
