import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A fake agent-browser that records its pid in `<dir>/pid` and then sleeps `seconds`, ignoring its args (test-only). */
export function slowBinary(seconds: number): { bin: string; pidFile: string } {
  const dir = mkdtempSync(join(tmpdir(), "slow-ab-"));
  const bin = join(dir, "agent-browser");
  const pidFile = join(dir, "pid");
  writeFileSync(bin, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep ${seconds}\n`);
  chmodSync(bin, 0o755);
  return { bin, pidFile };
}

/** True while the process with this pid exists. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw err;
  }
}
