import { chmodSync, copyFileSync, existsSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { replaceExecutable } from "../install/exec.replace.ts";
import { exeSuffix } from "../install/live.binary.ts";
import { isStoppedOnPurpose, serviceOp } from "../service/service.manager.ts";
import { SYSTEMD_UNIT } from "../service/service.units.ts";

// Going live in the new binary, and going back to the old one: the update helper keeps `<target>.prev` until it knows the
// new version answers, so a release that starts but breaks the dashboard never leaves the owner without a working binary.

/** Internal flag: the new binary runs install's go-live steps itself, so the snapshot carries its version. */
export const FINISH_FLAG = "finish";
const EXEC_MODE = 0o755;

/** Runs a command to its end; `stdout` is what it printed (stderr goes to ours). */
export type RunFinish = (argv: string[]) => Promise<{ code: number; stdout: string }>;

const spawnFinish: RunFinish = async (argv) => {
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "inherit", env: process.env });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  process.stdout.write(stdout);
  return { code, stdout };
};

/** Where the old binary waits during an update. */
export const previousPath = (target: string): string => `${target}.prev`;

/**
 * Runs `<target> update --finish` and fails with its exit code; returns what it printed. `dashboard: false` passes
 * `--no-dashboard` (only a binary that has the flag, i.e. the new one, may be given it).
 */
export async function finishIn(target: string, opts: { noLink?: boolean; dashboard?: boolean } = {}, run: RunFinish = spawnFinish): Promise<string> {
  const argv = [target, "update", `--${FINISH_FLAG}`, ...(opts.noLink ? ["--no-link"] : []), ...(opts.dashboard === false ? ["--no-dashboard"] : [])];
  const { code, stdout } = await run(argv);
  if (code !== 0) throw new CliError(`the new binary is in place, but going live failed (exit ${code}). Fix: run "claude-manager install"`);
  return stdout;
}

/** Copies the binary about to be replaced to `<target>.prev`; call it before the swap. */
export function keepPrevious(target: string): void {
  const prev = previousPath(target);
  try {
    copyFileSync(target, prev);
    chmodSync(prev, EXEC_MODE);
  } catch (err) {
    throw new Error(`keeping the old binary at ${prev} failed: ${(err as Error).message}`, { cause: err });
  }
}

/** What a rollback needs of the system; tests replace it. */
export interface RollbackDeps {
  run: RunFinish;
  /** Clears a crash-looping dashboard unit's start-limit, so the restart below is not refused. */
  resetFailed: () => Promise<void>;
  /** `isStoppedOnPurpose` (service.manager.ts). */
  stopped: () => Promise<boolean>;
}

/** systemd gives up on a unit after 5 starts in 300 s; `reset-failed` makes the next restart count from zero. A failure is logged, never fatal. */
export async function resetSystemdFailed(): Promise<void> {
  if (process.platform !== "linux") return;
  try {
    const proc = Bun.spawn(["systemctl", "--user", "reset-failed", SYSTEMD_UNIT], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) console.error(`update: systemctl reset-failed ${SYSTEMD_UNIT} exited ${code}: ${err.trim()}`);
  } catch (err) {
    console.error(`update: systemctl reset-failed ${SYSTEMD_UNIT} could not run: ${(err as Error).message}`);
  }
}

/** Restarts the installed dashboard service (or starts it); systemd's start limit is cleared first (service.platform.ts). */
export async function restartDashboardService(): Promise<void> {
  await serviceOp("restart", 0); // the port is only read by "install"
}

const REAL_ROLLBACK: RollbackDeps = { run: spawnFinish, resetFailed: resetSystemdFailed, stopped: () => isStoppedOnPurpose() };

/**
 * Puts `<target>.prev` back in place and has that old binary go live again (host and dashboard service restart on it).
 * It runs the old binary's plain `update --finish`, since restarting the service is what is wanted; only a service stopped
 * on purpose gets --no-dashboard, as an old binary may not know that rule.
 */
export async function restorePrevious(target: string, d: RollbackDeps = REAL_ROLLBACK): Promise<void> {
  const prev = previousPath(target);
  if (!existsSync(prev)) throw new CliError(`cannot roll back: the old binary ${prev} is missing`, 1, "server");
  const tmp = join(dirname(target), `.${basename(target)}.rollback-${process.pid}${exeSuffix()}`);
  try {
    copyFileSync(prev, tmp);
    chmodSync(tmp, EXEC_MODE);
    replaceExecutable(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`putting the old binary back from ${prev} failed: ${(err as Error).message}`, { cause: err });
  }
  await d.resetFailed();
  await finishIn(target, (await d.stopped()) ? { dashboard: false } : {}, d.run);
}
