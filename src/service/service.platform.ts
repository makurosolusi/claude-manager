import { BUS_HINT } from "./service.linux.ts";
import { plistPath, renderPlist, renderUnit, SERVICE_LABEL, SYSTEMD_UNIT, systemdUnitPath } from "./service.units.ts";

// The supervisors (launchd and systemd here, Task Scheduler in service.win32.ts) behind one shape. A platform only describes work (files plus argv steps); service.manager.ts runs
// it through an injectable runner, so tests never call the real launchctl or systemctl.

export interface Step { argv: string[]; /** A failure here is expected (e.g. bootout of a job that isn't loaded). */ mayFail?: boolean; /** Added to the error when the step fails. */ hint?: string }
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

export function darwinPlatform(uid: number): ServicePlatform {
  const domain = `gui/${uid}`;
  const target = `${domain}/${SERVICE_LABEL}`;
  const bootstrap = (mayFail = false): Step => ({ argv: ["launchctl", "bootstrap", domain, plistPath()], mayFail });
  const bootout: Step = { argv: ["launchctl", "bootout", target], mayFail: true };
  return {
    name: "darwin",
    unitPath: plistPath,
    install: () => ({ write: { path: plistPath(), content: renderPlist() }, pre: [], post: [bootout, bootstrap()] }),
    uninstall: () => ({ remove: plistPath(), pre: [], post: [bootout] }),
    // bootstrap fails when the job is already loaded; kickstart then starts it (with -k: kills it first).
    start: () => ({ pre: [], post: [bootstrap(true), { argv: ["launchctl", "kickstart", target] }] }),
    stop: () => ({ pre: [], post: [bootout] }),
    restart: () => ({ pre: [], post: [bootstrap(true), { argv: ["launchctl", "kickstart", "-k", target] }] }),
    statusStep: () => ({ argv: ["launchctl", "print", target], mayFail: true }),
    parseStatus: parseLaunchctlPrint,
  };
}

export function linuxPlatform(): ServicePlatform {
  const ctl = (...a: string[]): Step => ({ argv: ["systemctl", "--user", ...a], hint: BUS_HINT });
  return {
    name: "linux",
    unitPath: systemdUnitPath,
    install: () => ({ write: { path: systemdUnitPath(), content: renderUnit() }, pre: [ctl("daemon-reload"), ctl("enable", SYSTEMD_UNIT)], post: [ctl("restart", SYSTEMD_UNIT)] }),
    // disable while the file still exists; stop last, since it may stop this process (KillMode=process spares the shell).
    uninstall: () => ({ remove: systemdUnitPath(), pre: [{ ...ctl("disable", SYSTEMD_UNIT), mayFail: true }], post: [{ ...ctl("stop", SYSTEMD_UNIT), mayFail: true }, ctl("daemon-reload")] }),
    start: () => ({ pre: [], post: [ctl("start", SYSTEMD_UNIT)] }),
    stop: () => ({ pre: [], post: [ctl("stop", SYSTEMD_UNIT)] }),
    restart: () => ({ pre: [], post: [ctl("restart", SYSTEMD_UNIT)] }),
    statusStep: () => ({ ...ctl("show", SYSTEMD_UNIT, "-p", "ActiveState", "-p", "MainPID"), mayFail: true }),
    parseStatus: parseSystemctlShow,
  };
}
