import type { Caller } from "../control/control.caller.ts";
import { blockedOpenError } from "./browser.adblock.ts";
import { auditBrowser } from "./browser.audit.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { execVerb } from "./browser.exec.ts";
import { maskRemembered } from "./browser.mask.ts";
import { openAsked } from "./browser.qc.arrive.ts";
import { runPlan, said } from "./browser.qc.batch.ts";
import { claimCheck, guarded, QcStop, type QcRig } from "./browser.qc.guard.ts";
import { judge } from "./browser.qc.judge.ts";
import { STANCE_SCRIPT } from "./browser.qc.page.ts";
import { needsPhone, seeOnPhone, together } from "./browser.qc.phone.ts";
import { tidy } from "./browser.qc.text.ts";
import type { QcOpts, QcRun, Stance } from "./browser.qc.types.ts";
import { readSession, updateSession } from "./browser.registry.ts";
import type { RunResult } from "./browser.runner.ts";

// One check of a page at several sizes in light and dark: a few agent-browser batches that measure, ask axe-core and put the
// page back, run as one `qc` verb of execVerb (the owner's control, the audit and the loop count see one command).

const RESTLESS_ADDRESS = "the page sent itself to another address twice while it was checked; open the address it ends at and check that one";

const fail = (err: string): RunResult => ({ code: 1, out: "", err: `qc: ${err}` });
const done = (run: QcRun): RunResult => ({ code: 0, out: JSON.stringify(run), err: "" });

async function check(rig: QcRig, o: QcOpts): Promise<RunResult> {
  const { id, run } = rig;
  let stance = null as Stance | null;
  const counts = [0, 0];
  const gone = await runPlan(run, id, [
    { command: ["eval", STANCE_SCRIPT], take: (r) => void (stance = said<Stance>(r)) },
    { command: ["console"], take: (r) => void (counts[0] = (r.messages as unknown[]).length) },
    { command: ["errors"], take: (r) => void (counts[1] = (r.errors as unknown[]).length) },
  ]);
  if (gone || !stance) return fail(gone ?? "the page does not answer");
  const stood: Stance = stance;
  const opens = !!o.url && !o.opened;
  if (opens) {
    const lost = await openAsked(run, id, o.url!, stood.began);
    if (lost) return fail((readSession(id)?.adsBlocked && blockedOpenError(o.url!)) || lost);
  }
  // A page may send itself on by script right after it came: then the one it ends at is checked, once.
  const main = (await judge(rig, o, stood, opens ? counts : null)) ?? (await judge(rig, o, stood, null)) ?? RESTLESS_ADDRESS;
  if (typeof main === "string") return fail(main);
  // Without an address the page may hold what a second load would lose: then a narrow window is all there is of a phone.
  const all = o.url && needsPhone(main) ? await together(main, await seeOnPhone(rig, o.url, o, stood), o) : main;
  rig.check();
  return done(all);
}

/** What `browser qc` got: the run when it worked, else the exit code and message of the refused or failed one. */
export interface QcResult { code: number; err: string; note: string; run?: QcRun }

/** Runs the check in a session through execVerb, whose masking the answer passes before anything of it is cut short. */
export async function runQc(id: string, o: QcOpts, caller: Caller, deps: BrowserDeps): Promise<QcResult> {
  const claim = claimCheck(id, deps);
  if (typeof claim === "string") return { code: 1, err: claim, note: "" };
  try {
    return await runClaimed(id, o, caller, deps);
  } finally {
    claim.release();
  }
}

async function runClaimed(id: string, o: QcOpts, caller: Caller, deps: BrowserDeps): Promise<QcResult> {
  let stop = null as QcStop | null;
  const run: BrowserDeps["run"] = async (argv, stdin, opts) => {
    if (argv[2] !== "qc") return deps.run(argv, stdin, opts);
    // A takeover waits for a running verb, and this one is long: it clicks nothing and looks for him between its steps.
    updateSession(id, (s) => void (s.acting = null));
    try {
      return await check(guarded(id, deps.run, caller, o.isEnded), o);
    } catch (e) {
      if (!(e instanceof QcStop)) throw e;
      stop = e;
      return e.result;
    }
  };
  const r = await execVerb(id, ["qc", ...(o.url ? [o.url] : []), ...o.sizes, ...o.themes], caller, { ...deps, run });
  if (stop) return told(stop, id, caller);
  // Once more for each text on its own: in the JSON execVerb masked, a secret with a quote in it is spelled otherwise.
  const mask = (text: string) => maskRemembered(readSession(id)?.secrets, text);
  const cut = r.out.lastIndexOf("\n") + 1; // execVerb puts its notes (a hand-back) on lines before the answer
  return r.code === 0 ? { code: 0, err: r.err, note: r.out.slice(0, cut).trim(), run: tidy(JSON.parse(r.out.slice(cut)) as QcRun, mask) } : { code: r.code, err: r.err.split("\n").map((line) => tidy(line, mask)).join("\n"), note: r.out.trim() };
}

/** The exact text of a stop, and what execVerb does for one: the audit, and the address, so that what follows is refused too. */
function told({ result, note, at }: QcStop, id: string, caller: Caller): QcResult {
  const rec = at ? updateSession(id, (s) => void (s.url = at)) : readSession(id);
  if (rec) auditBrowser({ verb: "qc", decision: "deny", session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id, by: caller.id, note });
  return { code: result.code, err: result.err, note: "" };
}
