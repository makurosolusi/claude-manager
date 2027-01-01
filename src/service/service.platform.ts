import { BUS_HINT } from "./service.linux.ts";
import { plistPath, renderPlist, renderUnit, SERVICE_LABEL, serviceLogPath, SYSTEMD_UNIT, systemdUnitPath } from "./service.units.ts";

// The supervisors (launchd and systemd here, Task Scheduler in service.win32.ts) behind one shape. A platform only describes work (files plus argv steps); service.manager.ts runs
// it through an injectable runner, so tests never call the real launchctl or systemctl.

export interface Step { argv: string[]; /** A failure here is expected (e.g. bootout of a job that isn't loaded). */ mayFail?: boolean; /** Added to the error when the step fails. */ hint?: string; /** The whole error when the step fails, in place of the command and its output. */ failure?: string; /** With `failure`: what the step wrote to stderr follows it. */ withOutput?: boolean }
/**
 * One service operation. `pre` runs in this process; `post` may stop this very process (the dashboard running under
 * the supervisor), so the caller can hand it to a detached shell after answering.
 */
/** `exit`: the dashboard running under the supervisor ends itself with this code after answering, and the supervisor reacts to it. */
export interface Plan { exit?: number; write?: { path: string; content: string; encoding?: BufferEncoding }; remove?: string; pre: Step[]; post: Step[] }
export interface RunResult { code: number; stdout: string; stderr: string }
export type Runner = (argv: string[]) => Promise<RunResult>;

export interface ServicePlatform {
  name: "darwin" | "linux" | "win32";
  unitPath(): string;
  install(): Plan;
  uninstall(): Plan;
  start(): Plan;
  stop(): Plan;
  restart(): Plan;
  /** The step whose output `parseStatus` reads. */
  statusStep(): Step;
  /** Makes the supervisor read an edited unit file without restarting anything; launchd can't (it reads it at the next load). */
  reload?: Step;
  parseStatus(out: RunResult): { running: boolean; pid?: number };
}

const pidOf = (m: RegExpExecArray | null) => (m && Number(m[1]) > 0 ? Number(m[1]) : undefined);

/** `launchctl print` output → running + pid; a non-zero exit means the job isn't loaded. */
export function parseLaunchctlPrint(out: RunResult): { running: boolean; pid?: number } {
  if (out.code !== 0) return { running: false };
  const running = /^\s*state = running\s*$/m.test(out.stdout);
  const pid = pidOf(/^\s*pid = (\d+)\s*$/m.exec(out.stdout));
  return running ? { running, ...(pid ? { pid } : {}) } : { running: false };
}

/** `systemctl --user show -p ActiveState -p MainPID` output → running + pid. */
export function parseSystemctlShow(out: RunResult): { running: boolean; pid?: number } {
  const running = /^ActiveState=active$/m.test(out.stdout);
  const pid = pidOf(/^MainPID=(\d+)$/m.exec(out.stdout));
  return running ? { running, ...(pid ? { pid } : {}) } : { running: false };
}

/** Seconds a restarted job gets to run: launchd's 10 s ThrottleInterval plus the spawn. */
const LAUNCH_WAIT_S = 15;
/**
 * Both `sh -c` scripts take the args: target, domain, plist, seconds, failure sentence. Running means the same pid a
 * second apart.
 */
const JOB_CHECKS = `t=$1
pid() { launchctl print "$t" 2>/dev/null | awk '/^[[:space:]]*state = running$/ { r = 1 } /^[[:space:]]*pid = [0-9]+$/ { p = $3 } END { if (r) print p }'; }
up() { a=$(pid); [ -n "$a" ] && sleep 1 && [ "$(pid)" = "$a" ]; }
loaded() { launchctl print "$t" >/dev/null 2>&1; }
wait_up() { n=$1; while [ "$n" -gt 0 ]; do up && return 0; loaded || return 1; sleep 1; n=$((n - 1)); done; return 1; }`;
/**
 * Loads the job afresh, after bootout has finished: bootstrap fails while the old job is still ending, and launchd may
 * refuse for a moment after it is gone, so it is tried again every second. Nothing is started or waited for until one is
 * accepted: the old process must not be taken for the new one. bootout of a job that is not loaded is normal, so its
 * complaint is dropped, and of the refusals only the last is told: what stderr holds on failure is about the start.
 */
const LOAD_AFRESH = `launchctl bootout "$t" 2>/dev/null
n=$4; while [ "$n" -gt 0 ] && loaded; do sleep 1; n=$((n - 1)); done
n=$4; until said=$(launchctl bootstrap "$2" "$3" 2>&1); do
n=$((n - 1)); [ "$n" -gt 0 ] || { echo "$said" >&2; echo "$5" >&2; exit 1; }
sleep 1
done
launchctl kickstart "$t"
wait_up "$4" && exit 0
echo "$5" >&2
exit 1`;
/**
 * After a restart. On macOS the first spawn after the binary changed is killed (launchd still holds the old binary's
 * launch constraint: OS_REASON_CODESIGNING); launchd then updates it and respawns after ThrottleInterval. So wait for
 * that respawn: reloading earlier would throw the pending repair away, and `kickstart` can't hurry it. A job that never
 * gets there is loaded afresh once.
 */
const ENSURE_RUNNING = `${JOB_CHECKS}
wait_up "$4" && exit 0
${LOAD_AFRESH}`;

export function darwinPlatform(uid: number): ServicePlatform {
  const domain = `gui/${uid}`;
  const target = `${domain}/${SERVICE_LABEL}`;
  const bootstrap = (mayFail = false): Step => ({ argv: ["launchctl", "bootstrap", domain, plistPath()], mayFail });
  const bootout: Step = { argv: ["launchctl", "bootout", target], mayFail: true };
  const script = (code: string, failure: string): Step => ({ argv: ["/bin/sh", "-c", code, "sh", target, domain, plistPath(), String(LAUNCH_WAIT_S), failure], failure });
  const ensureRunning = () => script(ENSURE_RUNNING, `The dashboard did not come back after the restart; the reason is in ${serviceLogPath()}.`);
  /** The one way an edited plist takes effect. Its error also says what launchctl said. */
  const loadAfresh = (): Step => ({ ...script(`${JOB_CHECKS}\n${LOAD_AFRESH}`, `The dashboard did not start; the reason is in ${serviceLogPath()}.`), withOutput: true });
  return {
    name: "darwin",
    unitPath: plistPath,
    install: () => ({ write: { path: plistPath(), content: renderPlist() }, pre: [], post: [loadAfresh()] }),
    uninstall: () => ({ remove: plistPath(), pre: [], post: [bootout] }),
    // bootstrap fails when the job is already loaded; kickstart then starts it (with -k: kills it first).
    start: () => ({ pre: [], post: [bootstrap(true), { argv: ["launchctl", "kickstart", target] }] }),
    stop: () => ({ pre: [], post: [bootout] }),
    restart: () => ({ pre: [], post: [bootstrap(true), { argv: ["launchctl", "kickstart", "-k", target], mayFail: true }, ensureRunning()] }),
    statusStep: () => ({ argv: ["launchctl", "print", target], mayFail: true }),
    parseStatus: parseLaunchctlPrint,
  };
}

export function linuxPlatform(): ServicePlatform {
  const ctl = (...a: string[]): Step => ({ argv: ["systemctl", "--user", ...a], hint: BUS_HINT });
  /** `verb` with the start limit counted from zero: after a crash loop systemd refuses every start otherwise. */
  const afresh = (verb: "start" | "restart"): Step[] => [{ ...ctl("reset-failed", SYSTEMD_UNIT), mayFail: true }, ctl(verb, SYSTEMD_UNIT)];
  return {
    name: "linux",
    unitPath: systemdUnitPath,
    install: () => ({ write: { path: systemdUnitPath(), content: renderUnit() }, pre: [ctl("daemon-reload"), ctl("enable", SYSTEMD_UNIT)], post: afresh("restart") }),
    // disable while the file still exists; stop last, since it may stop this process (KillMode=process spares the shell).
    uninstall: () => ({ remove: systemdUnitPath(), pre: [{ ...ctl("disable", SYSTEMD_UNIT), mayFail: true }], post: [{ ...ctl("stop", SYSTEMD_UNIT), mayFail: true }, ctl("daemon-reload")] }),
    start: () => ({ pre: [], post: afresh("start") }),
    stop: () => ({ pre: [], post: [ctl("stop", SYSTEMD_UNIT)] }),
    restart: () => ({ pre: [], post: afresh("restart") }),
    statusStep: () => ({ ...ctl("show", SYSTEMD_UNIT, "-p", "ActiveState", "-p", "MainPID"), mayFail: true }),
    reload: ctl("daemon-reload"),
    parseStatus: parseSystemctlShow,
  };
}
