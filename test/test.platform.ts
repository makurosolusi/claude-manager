import { describe, test } from "bun:test";

/** True on Windows: tests branch on this instead of reading process.platform each time. */
export const isWin = process.platform === "win32";

/**
 * `describe`/`test` that run on macOS and Linux only. `why` names the POSIX-only thing under test (a signal, a file
 * mode, `sh`), so a skipped run says what Windows lacks, not just that it skipped.
 */
export const posixOnly = (why: string) => ({
  describe: (name: string, fn: () => void) => describe.skipIf(isWin)(isWin ? `${name} [POSIX only: ${why}]` : name, fn),
  test: (name: string, fn: () => unknown, timeout?: number) => test.skipIf(isWin)(isWin ? `${name} [POSIX only: ${why}]` : name, fn, timeout),
});

/** `describe`/`test` that run on Windows only; `why` names the Windows behaviour under test. */
export const winOnly = (why: string) => ({
  describe: (name: string, fn: () => void) => describe.skipIf(!isWin)(isWin ? name : `${name} [Windows only: ${why}]`, fn),
  test: (name: string, fn: () => unknown, timeout?: number) => test.skipIf(!isWin)(isWin ? name : `${name} [Windows only: ${why}]`, fn, timeout),
});
