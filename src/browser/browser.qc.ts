import type { Caller } from "../control/control.caller.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { execVerb } from "./browser.exec.ts";
import { PAGE_LOAD_MS } from "./browser.goto.ts";
import { readAxe, readConsole, readRequests, type AxeAnswer, type ConsoleEntry, type Fault, type PageRequest } from "./browser.qc.faults.ts";
import { beginScript, endScript, lookScript, STANCE_SCRIPT, suspectsScript, viewScript, type PageEnd, type PageLook, type PageStart, type Theme } from "./browser.qc.page.ts";
import type { ViewFacts } from "./browser.qc.checks.ts";
import type { Suspects } from "./browser.qc.suspects.ts";
import type { RunResult } from "./browser.runner.ts";

// One check of a page at several sizes in light and dark: a few agent-browser batches that measure, ask axe-core and put the
// page back, run as one `qc` verb of execVerb (the owner's control, the audit and the loop count see one command).

export const SIZES = { phone: [390, 844], tablet: [820, 1180], desktop: [1440, 900] } as const;
export type SizeName = keyof typeof SIZES;

export interface QcOpts {
  /** Opened first when given; without it the page that is open is checked. */
  url?: string;
  sizes: SizeName[];
  themes: Theme[];
  /** Where the picture of a view goes; null for none. */
  picture: ((theme: Theme, size: SizeName) => string) | null;
}

export interface QcRun {
  page: Omit<PageStart, "began">;
  /** Both themes look the same, so only the first was checked. */
  same: boolean;
  /** The theme marks that had to be set because the page does not follow the system. */
  marks: string[];
  views: { theme: Theme; size: SizeName }[];
  faults: Fault[];
  /** Seen but no fault: texts with an ellipsis, texts whose contrast axe cannot tell. */
  counted: { ellipsis: number; unsure: number };
  /** What could not be checked, with why. */
  unchecked: string[];
}

interface Step { success?: boolean; error?: string | null; result?: Record<string, unknown> | null }
type Take = (result: Record<string, unknown>) => void;
interface Plan { command: string[]; take?: Take; failed?: (why: string) => void }
interface Stance { width: number; height: number; scale: number; dark: boolean; calm: boolean }

/** The success criteria whose rules are asked for: contrast in each theme, names once. */
const CONTRAST_TAG = "wcag143";
const NAME_TAGS = "wcag111,wcag412";
const NO_SUSPECTS: Suspects = { texts: [], names: [], unasked: 0, unnamed: 0 };
const NO_PAGE = "the page went elsewhere or closed while it was checked";
/** `open` ran out of time but the page goes on loading, as browser.goto.ts knows it. */
const STILL_LOADING_RE = /waiting for (?:load state|the page to start navigating)/;

const firstLine = (text: string) => text.trim().split("\n")[0]!.slice(0, 200);
/** The page's answer of an `eval` step. */
const said = <T>(result: Record<string, unknown>) => JSON.parse(String(result.result)) as T;

/** Runs the steps in one process and hands each answer to its step; an error text when agent-browser gave none. */
async function runPlan(run: BrowserDeps["run"], id: string, plan: Plan[], pageTimeoutMs?: number): Promise<string | null> {
  const r = await run(["--session", id, "--json", "batch"], JSON.stringify(plan.map((p) => p.command)), pageTimeoutMs ? { pageTimeoutMs } : undefined);
  let steps: Step[];
  try {
    steps = JSON.parse(r.out) as Step[];
  } catch {
    return firstLine(r.err || r.out) || `agent-browser ended with code ${r.code}`;
  }
  if (!Array.isArray(steps)) return firstLine((steps as Step).error ?? r.err) || "agent-browser gave no answer";
  plan.forEach((p, i) => {
    const s = steps[i];
    if (!s?.success || !s.result) return p.failed?.(firstLine(s?.error ?? "no answer"));
    try {
      p.take?.(s.result);
    } catch (e) {
      p.failed?.(`unreadable answer (${firstLine((e as Error).message)})`);
    }
  });
  return null;
}

async function check(run: BrowserDeps["run"], id: string, o: QcOpts): Promise<RunResult> {
  let stance = null as Stance | null;
  const gone = await runPlan(run, id, [{ command: ["eval", STANCE_SCRIPT], take: (r) => void (stance = said<Stance>(r)) }]);
  const fail = (err: string): RunResult => ({ code: 1, out: "", err: `qc: ${err}` });
  if (gone || !stance) return fail(gone ?? "the page does not answer");
  const { width, height, scale, dark, calm } = stance;

  const media = (t: Theme) => ({ command: ["set", "media", t, ...(calm ? ["reduced-motion"] : [])] });
  const found = { page: null as PageStart | null, same: false, end: null as PageEnd | null, openError: "", lost: "", ellipsis: 0, unsure: 0 };
  const logs = { before: [0, 0], console: [] as ConsoleEntry[], errors: [] as ConsoleEntry[], requests: [] as PageRequest[] };
  const views: QcRun["views"] = [];
  const faults: Fault[] = [];
  const unchecked: string[] = [];
  let suspects = NO_SUSPECTS;

  const [first, second] = o.themes as [Theme, Theme?];
  const started: Plan[] = [];
  if (o.url) {
    started.push({ command: ["console"], take: (r) => void (logs.before[0] = (r.messages as unknown[]).length) }, { command: ["errors"], take: (r) => void (logs.before[1] = (r.errors as unknown[]).length) });
    started.push({ command: ["open", o.url], failed: (why) => void (STILL_LOADING_RE.test(why) || (found.openError = why)) });
  }
  started.push({ command: ["eval", beginScript()], take: (r) => void (found.page = said<PageStart>(r)), failed: (why) => void (found.lost = why) });
  for (const theme of ["light", "dark"] as const) started.push(media(theme), { command: ["eval", lookScript(theme)], take: (r) => void (found.same = said<PageLook>(r).same) });

  /** Every size in one theme, then what axe is to look at. */
  const viewsOf = (theme: Theme): Plan[] => {
    const plan: Plan[] = [media(theme)];
    for (const size of o.sizes) {
      const [w, h] = SIZES[size];
      const view = `${size} in ${theme}`;
      plan.push({ command: ["set", "viewport", String(w), String(h)] });
      plan.push({
        command: ["eval", viewScript(theme, size === "phone")],
        take: (r) => {
          const facts = said<ViewFacts>(r);
          views.push({ theme, size });
          found.ellipsis = Math.max(found.ellipsis, facts.ellipsis);
          if (facts.partial) unchecked.push(`the end of a very long page (${view})`);
          for (const { id: at, ...hit } of facts.hits) faults.push({ ...hit, id: String(at), theme, size });
        },
        failed: (why) => void unchecked.push(`${view} (${why})`),
      });
      if (o.picture) plan.push({ command: ["screenshot", o.picture(theme, size)], failed: (why) => void unchecked.push(`the picture of ${view} (${why})`) });
    }
    const failed = (why: string) => void unchecked.push(`contrast in ${theme} (${why})`, ...(theme === first ? [`names (${why})`] : []));
    plan.push({ command: ["eval", suspectsScript(theme === first)], take: (r) => void (suspects = said<Suspects>(r)), failed });
    return plan;
  };
  /** axe in the theme shown now; nothing to run when the page itself was sure of every text and name. */
  const axeOn = (theme: Theme): Plan[] => {
    const { texts, names, unasked, unnamed } = suspects;
    suspects = NO_SUSPECTS;
    found.unsure = Math.max(found.unsure, unasked);
    if (unnamed) unchecked.push(`the names of ${unnamed} more controls or pictures`);
    const ask = (tags: string, selectors: string[], what: string): Plan[] => (!selectors.length ? [] : [{
      command: ["a11y", "--tags", tags, "--selector", selectors.join(",")],
      take: (r) => {
        const axe = readAxe(r as unknown as AxeAnswer, theme);
        faults.push(...axe.faults);
        found.unsure = Math.max(found.unsure, axe.unsure + unasked);
      },
      failed: (why) => void unchecked.push(`${what} (${why})`),
    }]);
    return [...ask(CONTRAST_TAG, texts, `contrast in ${theme}`), ...ask(NAME_TAGS, names, "names")];
  };
  // Before axe runs: it writes to the page's console itself.
  const readLogs: Plan[] = [{ command: ["console"], take: (r) => void (logs.console = r.messages as ConsoleEntry[]) }, { command: ["errors"], take: (r) => void (logs.errors = r.errors as ConsoleEntry[]) }];
  const back: Plan[] = [
    media(dark ? "dark" : "light"),
    { command: ["set", "viewport", String(width), String(height), String(scale)] },
    { command: ["eval", endScript()], take: (r) => void (found.end = said<PageEnd>(r)) },
  ];
  const readNetwork: Plan = { command: ["network", "requests"], take: (r) => void (logs.requests = r.requests as PageRequest[]) };

  // Each theme's axe run needs what the views before it found, so there are up to three batches; the last puts the page back.
  let broken = await runPlan(run, id, [...started, ...viewsOf(first), ...readLogs], o.url ? PAGE_LOAD_MS : undefined);
  const next = found.same ? undefined : second;
  if (!broken && next && views.length) broken = await runPlan(run, id, [...axeOn(first), ...viewsOf(next)]);
  const last = broken || !views.length ? [] : axeOn(next ?? first);
  broken = (await runPlan(run, id, [...last, ...back, readNetwork])) ?? broken;
  if (!found.end) {
    const still = await runPlan(run, id, back); // the batch died on the way: put the page back on its own
    if (still || !found.end) return fail(`${broken ?? NO_PAGE}; the page may still have another size or theme: ${still ?? "it did not answer"}`);
  }
  if (broken) return fail(broken);
  if (found.openError) return fail(found.openError);
  const page = found.page;
  if (!page || page.href.startsWith("chrome-error:")) return fail(found.lost || "the page could not be loaded, the browser shows its error page");
  if (!/html/.test(page.type)) return fail(`this is no web page but ${page.type}; qc checks web pages only`);
  if (!views.length) return fail(`${NO_PAGE}: ${unchecked[0] ?? "no view answered"}`);

  const shown = new Set(faults.flatMap((f) => f.src ?? []));
  faults.push(...readRequests(logs.requests, page, shown));
  const errors = readConsole(logs, page, !!o.url);
  if (errors) faults.push(...errors);
  else unchecked.push("the console (it still holds errors of an earlier page; give the address to load it afresh)");
  const { began: _, ...about } = page;
  const answer: QcRun = { page: about, same: found.same, marks: found.same ? [] : found.end.marks, views, faults, counted: { ellipsis: found.ellipsis, unsure: found.unsure }, unchecked };
  return { code: 0, out: JSON.stringify(answer), err: "" };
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
