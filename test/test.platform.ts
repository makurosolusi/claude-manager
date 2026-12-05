import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostSockPath } from "../src/host/host.paths.ts";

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
 * Windows compiles each distinct source once per test run and copies it after that. Returns the path to spawn.
 */
export async function scriptBin(path: string, source: string): Promise<string> {
  if (!isWin) {
    writeFileSync(path, `#!/usr/bin/env bun\n${source}`, { mode: 0o755 });
    return path;
  }
  const base = path.replace(/\.ts$/, "");
  const exe = `${base}.exe`;
  const cached = compiled.get(source);
  if (cached && existsSync(cached)) {
    if (cached !== exe) copyFileSync(cached, exe);
    return exe;
  }
  // The entry needs a .ts name: Bun.build bundles an extensionless file as a plain asset, a program that does nothing.
  writeFileSync(`${base}.ts`, source);
  const built = await Bun.build({ entrypoints: [`${base}.ts`], compile: { outfile: exe } });
  if (!built.success) throw new AggregateError(built.logs, `compiling the test program ${base}.ts failed`);
  compiled.set(source, exe);
  return exe;
}
const compiled = new Map<string, string>();

/** argv of a child that just waits about `sec` seconds; Windows has no `sleep`. */
export const sleepArgv = (sec: number): string[] => (isWin ? ["ping", "-n", String(sec + 1), "127.0.0.1"] : ["sleep", String(sec)]);

/** A host socket path for a test server: `<dir>/<name>` on Unix; on Windows the named pipe the host would use for it. */
export const sockIn = (dir: string, name: string): string => (isWin ? hostSockPath("win32", join(dir, name)) : join(dir, name));

/** A display path (`~\proj\CLAUDE.md` on Windows) with `/` separators, so expectations are written once. */
export const slash = (p: string): string => p.replaceAll("\\", "/");
