import type { Caller } from "../control/control.caller.ts";
import { hostPath } from "./browser.audit.ts";
import { pausedMessage, PAUSED_EXIT } from "./browser.control.ts";
import { DASHBOARD_NOTE, DASHBOARD_REFUSED, isDashboardAddress } from "./browser.dashboard.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { readSession, updateSession } from "./browser.registry.ts";
import type { RunResult } from "./browser.runner.ts";

// What must hold during all of `browser qc`. It is one verb for execVerb but some thirty commands for the browser, and a page
// can go elsewhere or the owner can take over between any two of them: so each call is looked at here. And only one check at
// a time runs in a browser, as two would change its size under each other.

type Run = BrowserDeps["run"];

/** Ends the check at once; nothing more is measured. `at`: the dashboard's page the browser shows now, `note` for the audit. */
export class QcStop extends Error {
  constructor(readonly result: RunResult, readonly note: string, readonly at?: string) {
    super(result.err);
  }
}

/** `run` measures and is guarded; `putBack` is for leaving the browser as it was, which also runs after a stop. */
export interface QcRig { id: string; run: Run; putBack: Run; check(): void }

/** These never touch the page: while an address has not answered, any other command would hang. */
const PAGELESS = new Set(["open", "network"]);

export function guarded(id: string, run: Run, caller: Caller, isEnded?: () => boolean): QcRig {
  const check = () => {
    if (isEnded?.()) throw new QcStop({ code: 1, out: "", err: "qc: the check was ended from outside." }, "ended from outside");
    const rec = readSession(id);
    if (rec?.control === "owner") throw new QcStop({ code: PAUSED_EXIT, out: "", err: pausedMessage(id) }, "paused");
    // execVerb took the note of an earlier hand-back before the check began: this one is new.
    if (rec?.handBackMs != null) throw new QcStop({ code: 1, out: "", err: "qc: the owner used this browser while the page was checked; run qc again." }, "paused");
  };
  const watched: Run = async (argv, stdin, opts) => {
    check();
    const steps = argv.includes("batch") && stdin ? (JSON.parse(stdin) as string[][]) : null;
    if (!caller.agent || !steps) return run(argv, stdin, opts);
    const asks = steps.some(([verb]) => !PAGELESS.has(verb!));
    const r = await run(argv, asks ? JSON.stringify([...steps, ["get", "url"]]) : stdin, opts);
    const url = urlsOf(r.out).find(isDashboardAddress);
    if (url) throw new QcStop({ code: 1, out: "", err: DASHBOARD_REFUSED }, DASHBOARD_NOTE, hostPath(url));
    return r;
  };
  return { id, run: watched, putBack: run, check };
}

/** The addresses a batch's steps named; an answer that is none is runPlan's to tell. */
function urlsOf(out: string): string[] {
  try {
    const steps = JSON.parse(out) as { result?: { url?: unknown } | null }[];
    return Array.isArray(steps) ? steps.flatMap((s) => (typeof s?.result?.url === "string" ? [s.result.url] : [])) : [];
  } catch {
    return []; // runPlan reads the same text and says what is wrong with it
  }
}

/** No check takes this long: after it, a process with the same number is another one. */
const CHECK_MAX_MS = 10 * 60_000;

/** Marks the browser as being checked: how to take the mark off again, or what to tell when another check has it. */
export function claimCheck(id: string, deps: BrowserDeps): { release(): void } | string {
  const mark = { pid: process.pid, since: deps.now() };
  let busy = false;
  updateSession(id, (s) => {
    const by = s.checking;
    busy = !!by && mark.since - by.since < CHECK_MAX_MS && deps.pidAlive(by.pid);
    if (!busy) s.checking = mark;
  });
  if (busy) return `qc: another check is running in ${id}. Wait until it is done, or give the address without --session to check in a browser of its own.`;
  return { release: () => void updateSession(id, (s) => void (s.checking?.pid === mark.pid && s.checking.since === mark.since && (s.checking = null))) };
}
