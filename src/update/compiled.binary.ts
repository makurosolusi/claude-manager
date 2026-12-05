import { basename } from "node:path";

// Kept apart from update.service.ts, which pulls in the install code: src/cli.ts imports this on every start, hooks too.

const BUN_RUNTIMES = new Set(["bun", "bun.exe"]);

/** True when running as a compiled binary rather than `bun src/cli.ts`. */
export function isCompiledBinary(execPath: string = process.execPath): boolean {
  return !BUN_RUNTIMES.has(basename(execPath).toLowerCase());
}
