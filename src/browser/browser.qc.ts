import type { Caller } from "../control/control.caller.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { execVerb } from "./browser.exec.ts";
import { openAsked } from "./browser.qc.arrive.ts";
import { runPlan, said } from "./browser.qc.batch.ts";
import { judge } from "./browser.qc.judge.ts";
import { STANCE_SCRIPT } from "./browser.qc.page.ts";
import { needsPhone, seeOnPhone, together } from "./browser.qc.phone.ts";
import type { QcOpts, QcRun, Stance } from "./browser.qc.types.ts";
import type { RunResult } from "./browser.runner.ts";

// One check of a page at several sizes in light and dark: a few agent-browser batches that measure, ask axe-core and put the
// page back, run as one `qc` verb of execVerb (the owner's control, the audit and the loop count see one command).

const RESTLESS_ADDRESS = "the page sent itself to another address twice while it was checked; open the address it ends at and check that one";

const fail = (err: string): RunResult => ({ code: 1, out: "", err: `qc: ${err}` });
const done = (run: QcRun): RunResult => ({ code: 0, out: JSON.stringify(run), err: "" });

async function check(run: BrowserDeps["run"], id: string, o: QcOpts): Promise<RunResult> {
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
    if (lost) return fail(lost);
  }
  // A page may send itself on by script right after it came: then the one it ends at is checked, once.
  const main = (await judge(run, id, o, stood, opens ? counts : null)) ?? (await judge(run, id, o, stood, null)) ?? RESTLESS_ADDRESS;
  if (typeof main === "string") return fail(main);
  // Without an address the page may hold what a second load would lose: then a narrow window is all there is of a phone.
  if (!o.url || !needsPhone(main)) return done(main);
  return done(await together(main, await seeOnPhone(run, id, o.url, o, stood), o));
}

/** What `browser qc` got: the run when it worked, else the exit code and message of the refused or failed one. */
export interface QcResult { code: number; err: string; note: string; run?: QcRun }

/** Runs the check in a session through execVerb, whose masking the answer passes before anything of it is cut short. */
export async function runQc(id: string, o: QcOpts, caller: Caller, deps: BrowserDeps): Promise<QcResult> {
  const run: BrowserDeps["run"] = (argv, stdin, opts) => (argv[2] === "qc" ? check(deps.run, id, o) : deps.run(argv, stdin, opts));
  const r = await execVerb(id, ["qc", ...(o.url ? [o.url] : []), ...o.sizes, ...o.themes], caller, { ...deps, run });
  const cut = r.out.lastIndexOf("\n") + 1; // execVerb puts its notes (a hand-back) on lines before the answer
  return r.code === 0 ? { code: 0, err: r.err, note: r.out.slice(0, cut).trim(), run: JSON.parse(r.out.slice(cut)) as QcRun } : { code: r.code, err: r.err, note: r.out.trim() };
}
