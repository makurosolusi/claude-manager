import { PAGE_LOAD_MS } from "./browser.goto.ts";
import { runPlan, said, type Plan } from "./browser.qc.batch.ts";
import { ThemeContrast } from "./browser.qc.contrast.ts";
import { PHONE, type Phone } from "./browser.qc.device.ts";
import { readConsole, readRequests, unanswered, type ConsoleEntry, type Fault, type Gap, type PageRequest } from "./browser.qc.faults.ts";
import { QcStop, type QcRig } from "./browser.qc.guard.ts";
import { beginScript, endScript, lookScript, MOVED, suspectsScript, viewScript, type PageEnd, type PageLook, type PageStart, type Theme } from "./browser.qc.page.ts";
import { judgeOnPicture } from "./browser.qc.pixels.ts";
import type { Suspects } from "./browser.qc.suspects.ts";
import { SIZES, type QcOpts, type QcRun, type SizeName, type Stance, type ViewFacts } from "./browser.qc.types.ts";

// Judges the page of the active tab at every size and theme asked for, then puts the page back.

const NO_PAGE = "the page went elsewhere or closed while it was checked";
const AS_IT_WAS = "the page may still have another size or theme";
const OTHER_PAGE = "whether the site sends phones another page (give the address to see it as a phone)";

export const mediaStep = (theme: Theme, { calm }: Stance): Plan => ({ command: ["set", "media", theme, ...(calm ? ["reduced-motion"] : [])] });

/**
 * Null when the page went elsewhere meanwhile, a text when it could not be judged. `before`: how full the logs were before it
 * was opened, null when it was open already. `phone`: the tab is a phone, which has one size only and takes its own pictures.
 */
export async function judge(rig: QcRig, o: QcOpts, stance: Stance, before: number[] | null, phone?: Phone): Promise<QcRun | string | null> {
  const { id, run } = rig;
  const { width, height, scale, dark } = stance;
  const media = (t: Theme) => mediaStep(t, stance);
  const found = { page: null as PageStart | null, same: false, end: null as PageEnd | null, lost: "", unset: "", notBack: "", ellipsis: 0, over: null as ViewFacts["over"], moved: false };
  const logs = { before: before ?? [0, 0], console: [] as ConsoleEntry[], errors: [] as ConsoleEntry[], requests: [] as PageRequest[] };
  const views: QcRun["views"] = [];
  const faults: Fault[] = [];
  const unchecked: Gap[] = [];
  const missed = (kinds: Gap["kinds"], what: string, size?: SizeName) => (why: string) => {
    if (why.includes(MOVED)) found.moved = true;
    unchecked.push({ kinds, why: why ? `${what} (${why})` : what, size });
  };
  const on = phone ? " on the phone" : "";
  const screenOf = (size: SizeName) => (phone ? `${PHONE.width}x${PHONE.height}` : SIZES[size].join("x"));
  const contrast = new Map<Theme, ThemeContrast>();
  const showing = (size: SizeName) => ["set", "viewport", ...SIZES[size].map(String)];

  const [first, second] = o.themes as [Theme, Theme?];
  const started: Plan[] = [{ command: ["eval", beginScript()], take: (r) => void (found.page = said<PageStart>(r)), failed: (why) => void (found.lost = why) }];
  for (const theme of ["light", "dark"] as const) {
    let off = "";
    const failed = missed([], `whether it has two themes${on}`);
    started.push(
      { ...media(theme), failed: (why) => failed((off = why)) },
      { command: ["eval", lookScript(theme)], take: (r) => void (found.same = said<PageLook>(r).same && !off), failed },
    );
  }

  const waits: (NonNullable<ViewFacts["waits"]>[number] & { theme: Theme; size: SizeName })[] = [];
  const takeView = (facts: ViewFacts, theme: Theme, size: SizeName) => {
    views.push({ theme, size, screen: screenOf(size) });
    waits.push(...(facts.waits ?? []).map((w) => ({ ...w, theme, size })));
    found.ellipsis = Math.max(found.ellipsis, facts.ellipsis);
    found.over ??= facts.over;
    if (facts.partial) unchecked.push({ kinds: ["covered", "cut", ...(size === "phone" ? ["small" as const] : [])], why: `the end of a very long page (${size} in ${theme})`, size });
    if (facts.untried) unchecked.push({ kinds: ["covered"], why: `whether everything under a bar can be scrolled free (${size} in ${theme})`, size });
    for (const { id: at, ...hit } of facts.hits) faults.push({ ...hit, id: String(at), ...(hit.kind === "zoomed" ? { theme: null, size: null } : { theme, size }) });
  };
  /** Every size in one theme, each with what axe may have to look at. Where a size or the theme could not be set, nothing is judged. */
  const viewsOf = (theme: Theme): Plan[] => {
    const named = theme === first ? (["name"] as const) : [];
    const kindsOf = (sizes: SizeName[]): Gap["kinds"] => ["sideways", "covered", "cut", "picture", "contrast", ...named, ...(sizes.includes("phone") ? ["small" as const] : [])];
    const seen = new ThemeContrast(theme, on, missed);
    contrast.set(theme, seen);
    let noTheme = "";
    const plan: Plan[] = [{ ...media(theme), failed: (why) => missed(kindsOf(o.sizes), `${theme}, which could not be set${on}`)((found.unset = noTheme = why)) }];
    for (const size of o.sizes) {
      const view = `${size} in ${theme}`;
      let off = "";
      const isSet = () => !noTheme && !off;
      if (!phone) plan.push({ command: showing(size), failed: (why) => (noTheme ? undefined : missed(kindsOf([size]), `${view}, whose size could not be set`, size)((found.unset = off = why))) });
      plan.push(
        { command: ["eval", viewScript(theme, size === "phone")], take: (r) => isSet() && takeView(said<ViewFacts>(r), theme, size), failed: (why) => isSet() && missed(kindsOf([size]), view, size)((off = why)) },
        { command: ["eval", suspectsScript(theme === first)], take: (r) => isSet() && seen.add(size, said<Suspects>(r)), failed: (why) => isSet() && missed(["contrast", ...named], `contrast${named.length ? " and names" : ""} of ${view}${on}`, size)(why) },
      );
      if (o.picture && !phone) plan.push({ command: ["screenshot", o.picture(theme, size)], failed: missed([], `the picture of ${view}`, size) });
    }
    return plan;
  };
  /** Judges the texts over pictures at each size by the picture of that view; the phone's is taken only now. */
  const readPictures = async (theme: Theme) => {
    const { at } = contrast.get(theme)!;
    if (!o.picture || found.moved) return;
    for (const [size, seen] of at) {
      const file = o.picture(theme, size);
      if (phone) {
        rig.check();
        await phone.picture(file).catch((e: unknown) => missed([], `the picture of ${size} in ${theme}`)((e as Error).message));
      }
      const { onPicture, width: seenWidth } = seen.suspects;
      seen.pictures = judgeOnPicture(file, seenWidth, onPicture, phone ? PHONE.width * PHONE.scale : seenWidth).catch((e: unknown) => {
        missed([], `texts over pictures of ${size} in ${theme}${on}`, size)((e as Error).message);
        return { weak: [], unsure: onPicture };
      });
    }
  };
  const axeOn = (theme: Theme) => contrast.get(theme)!.ask(o.sizes, showing);
  // Before axe runs: it writes to the page's console itself.
  const readLogs: Plan[] = [
    { command: ["console"], take: (r) => void (logs.console = r.messages as ConsoleEntry[]), failed: missed(["console"], `the console${on}`) },
    { command: ["errors"], take: (r) => void (logs.errors = r.errors as ConsoleEntry[]), failed: missed(["console"], `the script errors${on}`) },
  ];
  const notBack = (what: string) => (why: string) => void (found.notBack = `${what} (${why})`);
  const back: Plan[] = [
    { ...media(dark ? "dark" : "light"), failed: notBack("the theme") },
    ...(phone ? [] : [{ command: ["set", "viewport", String(width), String(height), String(scale)], failed: notBack("the size") }]),
    { command: ["eval", endScript()], take: (r) => void (found.end = said<PageEnd>(r)) },
  ];
  /** On its own, also after a stop: null when the page stands as before, else why not. */
  const putBack = async (): Promise<string | null> => {
    found.notBack = "";
    const why = await runPlan(rig.putBack, id, back).catch((e: unknown) => (e as Error).message);
    return why ?? (found.notBack || (found.end ? null : "it did not answer"));
  };
  const readNetwork: Plan = { command: ["network", "requests"], take: (r) => void (logs.requests = r.requests as PageRequest[]), failed: missed(["request"], `the requests${on}`) };

  // Each theme's axe run needs what the views before it found, so there are up to three batches; the last puts the page back.
  let broken: string | null;
  try {
    broken = await runPlan(run, id, [...started, ...viewsOf(first), ...readLogs], before ? PAGE_LOAD_MS : undefined);
    await readPictures(first);
    const next = found.same || found.moved ? undefined : second;
    if (!broken && next && (views.length || found.unset)) {
      broken = await runPlan(run, id, [...axeOn(first), ...viewsOf(next)]);
      await readPictures(next);
    }
    const last = broken || found.moved || !views.length ? [] : axeOn(next ?? first);
    broken = (await runPlan(run, id, [...last, ...back, readNetwork])) ?? broken;
  } catch (e) {
    // The phone's tab is closed instead.
    const still = phone ? null : await putBack();
    if (still && e instanceof QcStop) e.result.err += `\nqc: ${AS_IT_WAS}: ${still}`;
    else if (still) throw new Error(`${(e as Error).message}; ${AS_IT_WAS}: ${still}`, { cause: e });
    throw e;
  }
  if (!found.end || found.notBack) {
    const still = await putBack(); // the batch died on the way, or a step of it failed
    if (!found.end) return `${broken ?? NO_PAGE}; ${AS_IT_WAS}: ${still}`;
    if (still) unchecked.push({ kinds: [], why: `${AS_IT_WAS}: ${still}` });
  }
  if (broken) return broken;
  const page = found.page;
  if (page?.href.startsWith("chrome-error:")) return "the page could not be loaded, the browser shows its error page";
  if (page && !/html/.test(page.type)) return `this is no web page but ${page.type}; qc checks web pages only`;
  if (found.moved || found.end.moved) return null;
  if (!page) return found.lost || NO_PAGE;
  if (!views.length) return `${found.unset ? "no view could be judged" : NO_PAGE}: ${unchecked.find((g) => g.kinds.length)?.why ?? "no view answered"}`;

  const { loading, broken: dead } = found.end.pictures ?? { loading: 0, broken: [] };
  // A picture that failed after a view had looked is a fault of that view too.
  for (const hit of dead) faults.push(...waits.filter((w) => w.id === hit.id).map(({ below, theme, size }) => ({ ...hit, id: String(hit.id), below, theme, size })));
  const counted: QcRun["counted"] = { ellipsis: found.ellipsis, unsure: 0, pictures: loading, requests: unanswered(logs.requests, page) };
  for (const [theme, seen] of contrast) {
    const got = await seen.result(views.filter((v) => v.theme === theme).map((v) => v.size));
    faults.push(...got.faults);
    if (got.unsure.unsure > counted.unsure) Object.assign(counted, got.unsure);
  }
  const shown = new Set(faults.flatMap((f) => f.src ?? []));
  faults.push(...readRequests(logs.requests, page, shown));
  const errors = readConsole(logs, page, !!before);
  if (errors) faults.push(...errors);
  else unchecked.push({ kinds: ["console"], why: "the console (it still holds errors of an earlier page; give the address to load it afresh)" });
  if (!o.url && faults.some((f) => f.kind === "sideways" && f.size === "phone")) unchecked.unshift({ kinds: [], why: OTHER_PAGE });
  const { began: _, ...about } = page;
  return { page: about, same: found.same, marks: found.same ? [] : found.end.marks, views, faults, counted, over: found.over, unchecked };
}
