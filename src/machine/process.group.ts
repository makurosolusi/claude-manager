// Process groups and console windows across platforms. On Unix a child spawned `detached` leads its own process group,
// so one signal reaches the tools it started. On Windows `detached` gives a console child no console, so every console
// program it starts opens a VISIBLE window (spike S4); there a child stays attached with `windowsHide`, and the tree is
// ended with `taskkill /T`.

const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Spawn options for any child: hidden on Windows, nothing elsewhere (macOS and Linux options stay as they were). */
export const hidden = (platform: string = process.platform): { windowsHide?: true } => (platform === "win32" ? { windowsHide: true } : {});

/** Spawn options for a child that must lead its own group: `detached` on Unix, attached and hidden on Windows (S4). */
export const ownGroup = (platform: string = process.platform): { detached?: true; windowsHide?: true } =>
  (platform === "win32" ? { windowsHide: true } : { detached: true });

/** argv that ends `pid` and every process it started, forcefully (Windows has no signals to send a tree). */
export const taskkillArgv = (pid: number): string[] => ["taskkill", "/PID", String(pid), "/T", "/F"];
/** taskkill's exit code when the pid is not there. */
const TASKKILL_NOT_FOUND = 128;

export type SyncRun = (argv: string[]) => { exitCode: number | null; stderr: string };
const runSync: SyncRun = (argv) => {
  const r = Bun.spawnSync(argv, { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true });
  return { exitCode: r.exitCode, stderr: r.stderr.toString() };
};

/**
 * Sends `sig` to the process group `pid` leads and to nothing else (Unix); on Windows ends the tree with taskkill whatever
 * the signal. For a leader that may be gone already: its pid could belong to another process by now. False when no such group.
 */
export function signalGroupOnly(pid: number, sig: NodeJS.Signals, platform: string = process.platform, run: SyncRun = runSync): boolean {
  if (platform === "win32") {
    try {
      const r = run(taskkillArgv(pid));
      if (r.exitCode === 0) return true;
      if (r.exitCode !== TASKKILL_NOT_FOUND) console.error(`process: taskkill of tree ${pid} exited ${r.exitCode}: ${r.stderr.trim()}`);
    } catch (err) {
      console.error(`process: taskkill of tree ${pid} could not run: ${msg(err)}`);
    }
  } else {
    try {
      process.kill(-pid, sig);
      return true;
    } catch (err) {
      if (errCode(err) !== "ESRCH" && errCode(err) !== "EPERM") console.error(`process: ${sig} to process group ${pid} failed: ${msg(err)}`);
    }
  }
  return false;
}

/**
 * Sends `sig` to the process group `pid` leads, falling back to `pid` alone (Unix); on Windows ends the tree with
 * taskkill whatever the signal. False when the process is gone; other failures are logged.
 */
export function signalGroup(pid: number, sig: NodeJS.Signals, platform: string = process.platform, run: SyncRun = runSync): boolean {
  if (signalGroupOnly(pid, sig, platform, run)) return true;
  try {
    process.kill(pid, sig);
    return true;
  } catch (err) {
    if (errCode(err) !== "ESRCH") console.error(`process: ${sig} to pid ${pid} failed: ${msg(err)}`);
    return false;
  }
}
