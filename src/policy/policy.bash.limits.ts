// Work limits of the Bash classifiers. A hook that overruns its timeout, or throws, lets the call run unchecked, so every
// scan is bounded and running out counts against the command. Hook fast path: no imports.

/**
 * A longer shell command is denied before any scan. The slowest inputs found at this size (test/hook.dos.test.ts) decide
 * in well under 250 ms with the process start included; files belong in Write, scripts in a file.
 */
export const MAX_COMMAND_CHARS = 32_768;
/** Longest path looked up (PATH_MAX is 1024 on macOS, 4096 on Linux). */
export const MAX_PATH_CHARS = 4096;

/** A scan ran out of work units: the caller counts the command as whatever it was looking for. */
export class ScanBudgetError extends Error {
  override name = "ScanBudgetError";
}

/** Work left for one scan; `spend` throws once it is used up. */
export class Budget {
  constructor(private left: number) {}
  spend(n = 1): void {
    this.left -= n;
    if (this.left < 0) throw new ScanBudgetError("command too complex to check");
  }
}

/** `fn()`, or true when it ran out of budget. Any other error is the caller's. */
export function trueWhenSpent(fn: () => boolean): boolean {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ScanBudgetError) return true;
    throw err;
  }
}
