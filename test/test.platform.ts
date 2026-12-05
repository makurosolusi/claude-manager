import { describe, expect, test } from "bun:test";
import { statSync, writeFileSync } from "node:fs";

/** True on Windows: tests branch on this instead of reading process.platform each time. */
export const isWin = process.platform === "win32";

/**
 * `describe`/`test` that run on macOS and Linux only. `why` names the POSIX-only thing under test (a signal, a file
 * mode, `sh`), so a skipped run says what Windows lacks, not just that it skipped.
 */
export const posixOnly = (why: string) => ({
  describe: (name: string, fn: () => void) => describe.skipIf(isWin)(isWin ? `${name} [POSIX only: ${why}]` : name, fn),
  test: (name: string, fn: () => void | Promise<unknown>, timeout?: number) => test.skipIf(isWin)(isWin ? `${name} [POSIX only: ${why}]` : name, fn, timeout),
});

/** `describe`/`test` that run on Windows only; `why` names the Windows behaviour under test. */
export const winOnly = (why: string) => ({
  describe: (name: string, fn: () => void) => describe.skipIf(!isWin)(isWin ? name : `${name} [Windows only: ${why}]`, fn),
  test: (name: string, fn: () => void | Promise<unknown>, timeout?: number) => test.skipIf(!isWin)(isWin ? name : `${name} [Windows only: ${why}]`, fn, timeout),
});

/**
 * Asserts POSIX permission bits of a path (stat-ed here) or a mode. Windows has none (stat reports 0o666/0o777 whatever
 * was chmod-ed, and fails with EACCES on a socket), so it checks nothing there.
 */
export function expectMode(pathOrMode: string | number, want: number): void {
  if (isWin) return;
  expect((typeof pathOrMode === "number" ? pathOrMode : statSync(pathOrMode).mode) & 0o777).toBe(want);
}

/**
 * A program made from a Bun script, for a test that spawns it by path (a fake `claude`): `path` itself as an executable
 * `#!/usr/bin/env bun` file on Unix; on Windows, which runs no shebang, the script compiled to `<path without .ts>.exe`.
 * Returns the path to spawn.
 */
export async function scriptBin(path: string, source: string): Promise<string> {
  if (!isWin) {
    writeFileSync(path, `#!/usr/bin/env bun\n${source}`, { mode: 0o755 });
    return path;
  }
  writeFileSync(path, source);
  const exe = `${path.replace(/\.ts$/, "")}.exe`;
  const built = await Bun.build({ entrypoints: [path], compile: { outfile: exe } });
  if (!built.success) throw new AggregateError(built.logs, `compiling the test program ${path} failed`);
  return exe;
}

/** argv of a child that just waits about `sec` seconds; Windows has no `sleep`. */
export const sleepArgv = (sec: number): string[] => (isWin ? ["ping", "-n", String(sec + 1), "127.0.0.1"] : ["sleep", String(sec)]);
