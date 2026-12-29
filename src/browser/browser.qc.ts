import type { Caller } from "../control/control.caller.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { execVerb } from "./browser.exec.ts";
import { PAGE_LOAD_MS } from "./browser.goto.ts";
import { openAsked } from "./browser.qc.arrive.ts";
import { runPlan, said, type Plan } from "./browser.qc.batch.ts";
import type { ViewFacts } from "./browser.qc.checks.ts";
import { readAxe, readConsole, readRequests, type AxeAnswer, type ConsoleEntry, type Fault, type Gap, type Named, type PageRequest } from "./browser.qc.faults.ts";
import { beginScript, endScript, lookScript, MOVED, STANCE_SCRIPT, suspectsScript, viewScript, type PageEnd, type PageLook, type PageStart, type Theme } from "./browser.qc.page.ts";
import { judgeOnPicture, type PictureVerdicts } from "./browser.qc.pixels.ts";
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
  /** Seen but no fault: texts with an ellipsis; texts whose contrast nobody could tell, how many of them over pictures, and the first. */
  counted: { ellipsis: number; unsure: number; onPictures?: number; first?: Named | null };
  /** What lies over the whole page, so that nothing behind it could be judged. */
  over?: ViewFacts["over"];
  /** What was not judged to the end; the report calls none of those kinds fine. */
  unchecked: Gap[];
}

interface Stance { began: number; width: number; height: number; scale: number; dark: boolean; calm: boolean }

/** The success criteria whose rules are asked for: contrast in each theme, names once. */
const CONTRAST_TAG = "wcag143";
const NAME_TAGS = "wcag111,wcag412";
const NO_PAGE = "the page went elsewhere or closed while it was checked";
const RESTLESS_ADDRESS = "the page sent itself to another address twice while it was checked; open the address it ends at and check that one";

const fail = (err: string): RunResult => ({ code: 1, out: "", err: `qc: ${err}` });
const ratioOf = (r: number) => String(Math.floor(r * 100) / 100);

async function check(run: BrowserDeps["run"], id: string, o: QcOpts): Promise<RunResult> {
  let stance = null as Stance | null;
  const before = [0, 0];
  const gone = await runPlan(run, id, [
    { command: ["eval", STANCE_SCRIPT], take: (r) => void (stance = said<Stance>(r)) },
    { command: ["console"], take: (r) => void (before[0] = (r.messages as unknown[]).length) },
    { command: ["errors"], take: (r) => void (before[1] = (r.errors as unknown[]).length) },
  ]);
  if (gone || !stance) return fail(gone ?? "the page does not answer");
  if (o.url) {
    const lost = await openAsked(run, id, o.url, (stance as Stance).began);
    if (lost) return fail(lost);
  }
  // A page may send itself on by script right after it came: then the one it ends at is checked, once.
  return (await judge(run, id, o, stance, o.url ? before : null)) ?? (await judge(run, id, o, stance, null)) ?? fail(RESTLESS_ADDRESS);
}

/** Checks the page that is there. Null when it went elsewhere meanwhile. `before`: how full the logs were before it was opened, null when it was open already. */
async function judge(run: BrowserDeps["run"], id: string, o: QcOpts, { width, height, scale, dark, calm }: Stance, before: number[] | null): Promise<RunResult | null> {
  const media = (t: Theme) => ({ command: ["set", "media", t, ...(calm ? ["reduced-motion"] : [])] });
  const found = { page: null as PageStart | null, same: false, end: null as PageEnd | null, lost: "", ellipsis: 0, over: null as ViewFacts["over"], moved: false };
  const logs = { before: before ?? [0, 0], console: [] as ConsoleEntry[], errors: [] as ConsoleEntry[], requests: [] as PageRequest[] };
  const views: QcRun["views"] = [];
  const faults: Fault[] = [];
  const unchecked: Gap[] = [];
  const missed = (kinds: Gap["kinds"], what: string) => (why: string) => {
    if (why.includes(MOVED)) found.moved = true;
    unchecked.push({ kinds, why: `${what} (${why})` });
  };
  /** For each theme: the texts and names that may be at fault, what the picture says of some and axe of the others. */
  const contrast = new Map<Theme, { suspects: Suspects; pictures: Promise<PictureVerdicts>; axe: { unsure: number; first: Named | null } }>();

  const [first, second] = o.themes as [Theme, Theme?];
  const started: Plan[] = [{ command: ["eval", beginScript()], take: (r) => void (found.page = said<PageStart>(r)), failed: (why) => void (found.lost = why) }];
  for (const theme of ["light", "dark"] as const) started.push(media(theme), { command: ["eval", lookScript(theme)], take: (r) => void (found.same = said<PageLook>(r).same), failed: missed([], "whether it has two themes") });

  const takeView = (facts: ViewFacts, theme: Theme, size: SizeName) => {
    views.push({ theme, size });
    found.ellipsis = Math.max(found.ellipsis, facts.ellipsis);
    found.over ??= facts.over;
    if (facts.partial) unchecked.push({ kinds: ["covered", "cut", ...(size === "phone" ? ["small" as const] : [])], why: `the end of a very long page (${size} in ${theme})` });
    if (facts.untried) unchecked.push({ kinds: ["covered"], why: `whether everything under a bar can be scrolled free (${size} in ${theme})` });
    for (const { id: at, ...hit } of facts.hits) faults.push({ ...hit, id: String(at), theme, size });
  };
  const takeSuspects = (suspects: Suspects, theme: Theme) => {
    const file = o.picture?.(theme, o.sizes.at(-1)!); // the view that is on the screen now
    const undecided: PictureVerdicts = { weak: [], unsure: suspects.onPicture };
    const pictures = file ? judgeOnPicture(file, suspects.width, suspects.onPicture).catch((e: unknown) => (missed([], `texts over pictures in ${theme}`)((e as Error).message), undecided)) : Promise.resolve(undecided);
    contrast.set(theme, { suspects, pictures, axe: { unsure: 0, first: null } });
  };
  /** Every size in one theme, then what axe is to look at. */
  const viewsOf = (theme: Theme): Plan[] => {
    const plan: Plan[] = [media(theme)];
    for (const size of o.sizes) {
      const [w, h] = SIZES[size];
      const view = `${size} in ${theme}`;
      plan.push({ command: ["set", "viewport", String(w), String(h)] });
      plan.push({ command: ["eval", viewScript(theme, size === "phone")], take: (r) => takeView(said<ViewFacts>(r), theme, size), failed: missed(["sideways", "covered", "cut", "small", "picture"], view) });
      if (o.picture) plan.push({ command: ["screenshot", o.picture(theme, size)], failed: missed([], `the picture of ${view}`) });
    }
    const failed = (why: string) => {
      missed(["contrast"], `contrast in ${theme}`)(why);
      if (theme === first) missed(["name"], "names")(why);
    };
    plan.push({ command: ["eval", suspectsScript(theme === first)], take: (r) => takeSuspects(said<Suspects>(r), theme), failed });
    return plan;
  };
  /** axe in the theme shown now; nothing to run when the page itself was sure of every text and name. */
  const axeOn = (theme: Theme): Plan[] => {
    const seen = contrast.get(theme);
    if (!seen) return [];
    const { texts, names, unnamed } = seen.suspects;
    if (unnamed) unchecked.push({ kinds: ["name"], why: `the names of ${unnamed} more controls or pictures` });
    const ask = (tags: string, selectors: string[], failed: Plan["failed"]): Plan[] => (!selectors.length ? [] : [{
      command: ["a11y", "--tags", tags, "--selector", selectors.join(",")],
      take: (r) => {
        const axe = readAxe(r as unknown as AxeAnswer, theme);
        faults.push(...axe.faults);
        if (tags === CONTRAST_TAG) seen.axe = axe;
      },
      failed,
    }]);
    return [...ask(CONTRAST_TAG, texts, missed(["contrast"], `contrast in ${theme}`)), ...ask(NAME_TAGS, names, missed(["name"], "names"))];
  };
  // Before axe runs: it writes to the page's console itself.
  const readLogs: Plan[] = [
    { command: ["console"], take: (r) => void (logs.console = r.messages as ConsoleEntry[]), failed: missed(["console"], "the console") },
    { command: ["errors"], take: (r) => void (logs.errors = r.errors as ConsoleEntry[]), failed: missed(["console"], "the script errors") },
  ];
  const back: Plan[] = [
    media(dark ? "dark" : "light"),
    { command: ["set", "viewport", String(width), String(height), String(scale)] },
    { command: ["eval", endScript()], take: (r) => void (found.end = said<PageEnd>(r)) },
  ];
  const readNetwork: Plan = { command: ["network", "requests"], take: (r) => void (logs.requests = r.requests as PageRequest[]), failed: missed(["request"], "the requests") };

  // Each theme's axe run needs what the views before it found, so there are up to three batches; the last puts the page back.
  let broken = await runPlan(run, id, [...started, ...viewsOf(first), ...readLogs], before ? PAGE_LOAD_MS : undefined);
  const next = found.same || found.moved ? undefined : second;
  if (!broken && next && views.length) broken = await runPlan(run, id, [...axeOn(first), ...viewsOf(next)]);
  const last = broken || found.moved || !views.length ? [] : axeOn(next ?? first);
  broken = (await runPlan(run, id, [...last, ...back, readNetwork])) ?? broken;
  if (!found.end) {
    const still = await runPlan(run, id, back); // the batch died on the way: put the page back on its own
    if (still || !found.end) return fail(`${broken ?? NO_PAGE}; the page may still have another size or theme: ${still ?? "it did not answer"}`);
  }
  if (broken) return fail(broken);
  const page = found.page;
  if (page?.href.startsWith("chrome-error:")) return fail("the page could not be loaded, the browser shows its error page");
  if (page && !/html/.test(page.type)) return fail(`this is no web page but ${page.type}; qc checks web pages only`);
  if (found.moved || found.end.moved) return null;
  if (!page) return fail(found.lost || NO_PAGE);
  if (!views.length) return fail(`${NO_PAGE}: ${unchecked[0]?.why ?? "no view answered"}`);

  const counted: QcRun["counted"] = { ellipsis: found.ellipsis, unsure: 0 };
  for (const [theme, { suspects, pictures, axe }] of contrast) {
    const { weak, unsure } = await pictures;
    for (const { text: t, ratio } of weak) faults.push({ kind: "contrast", id: t.id, name: t.name, text: t.text, detail: `${ratioOf(ratio)} where ${t.need} is needed, over a picture`, theme, size: null });
    const onPictures = unsure.length + suspects.offPicture;
    const all = onPictures + suspects.unasked + axe.unsure;
    if (all > counted.unsure) Object.assign(counted, { unsure: all, onPictures, first: unsure[0] ? { name: unsure[0].name, text: unsure[0].text } : (suspects.first ?? axe.first) });
  }
  const shown = new Set(faults.flatMap((f) => f.src ?? []));
  faults.push(...readRequests(logs.requests, page, shown));
  const errors = readConsole(logs, page, !!before);
  if (errors) faults.push(...errors);
  else unchecked.push({ kinds: ["console"], why: "the console (it still holds errors of an earlier page; give the address to load it afresh)" });
  const { began: _, ...about } = page;
  const answer: QcRun = { page: about, same: found.same, marks: found.same ? [] : found.end.marks, views, faults, counted, over: found.over, unchecked };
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
