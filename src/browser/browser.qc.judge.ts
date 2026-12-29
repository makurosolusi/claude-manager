import { PAGE_LOAD_MS } from "./browser.goto.ts";
import { runPlan, said, type Plan } from "./browser.qc.batch.ts";
import { PHONE, type Phone } from "./browser.qc.device.ts";
import { readAxe, readConsole, readRequests, type AxeAnswer, type ConsoleEntry, type Fault, type Gap, type Named, type PageRequest } from "./browser.qc.faults.ts";
import type { QcRig } from "./browser.qc.guard.ts";
import { beginScript, endScript, lookScript, MOVED, suspectsScript, viewScript, type PageEnd, type PageLook, type PageStart, type Theme } from "./browser.qc.page.ts";
import { judgeOnPicture, type PictureVerdicts } from "./browser.qc.pixels.ts";
import type { Suspects } from "./browser.qc.suspects.ts";
import { SIZES, type QcOpts, type QcRun, type SizeName, type Stance, type ViewFacts } from "./browser.qc.types.ts";

// Judges the page of the active tab at every size and theme asked for, then puts the page back.

/** The success criteria whose rules are asked for: contrast in each theme, names once. */
const CONTRAST_TAG = "wcag143";
const NAME_TAGS = "wcag111,wcag412";
const NO_PAGE = "the page went elsewhere or closed while it was checked";
const OTHER_PAGE = "whether the site sends phones another page (give the address to see it as a phone)";

const ratioOf = (r: number) => String(Math.floor(r * 100) / 100);
export const mediaStep = (theme: Theme, { calm }: Stance): Plan => ({ command: ["set", "media", theme, ...(calm ? ["reduced-motion"] : [])] });

/**
 * Null when the page went elsewhere meanwhile, a text when it could not be judged. `before`: how full the logs were before it
 * was opened, null when it was open already. `phone`: the tab is a phone, which has one size only and takes its own pictures.
 */
export async function judge(rig: QcRig, o: QcOpts, stance: Stance, before: number[] | null, phone?: Phone): Promise<QcRun | string | null> {
  const { id, run } = rig;
  const { width, height, scale, dark } = stance;
  const media = (t: Theme) => mediaStep(t, stance);
  const found = { page: null as PageStart | null, same: false, end: null as PageEnd | null, lost: "", ellipsis: 0, over: null as ViewFacts["over"], moved: false };
  const logs = { before: before ?? [0, 0], console: [] as ConsoleEntry[], errors: [] as ConsoleEntry[], requests: [] as PageRequest[] };
  const views: QcRun["views"] = [];
  const faults: Fault[] = [];
  const unchecked: Gap[] = [];
  const missed = (kinds: Gap["kinds"], what: string, size?: SizeName) => (why: string) => {
    if (why.includes(MOVED)) found.moved = true;
    unchecked.push({ kinds, why: `${what} (${why})`, size });
  };
  const on = phone ? " on the phone" : "";
  const screenOf = (size: SizeName) => (phone ? `${PHONE.width}x${PHONE.height}` : SIZES[size].join("x"));
  /** For each theme: the texts and names that may be at fault, what the picture says of some and axe of the others. */
  const contrast = new Map<Theme, { suspects: Suspects; pictures: Promise<PictureVerdicts>; axe: { unsure: number; first: Named | null } }>();

  const [first, second] = o.themes as [Theme, Theme?];
  const started: Plan[] = [{ command: ["eval", beginScript()], take: (r) => void (found.page = said<PageStart>(r)), failed: (why) => void (found.lost = why) }];
  for (const theme of ["light", "dark"] as const) started.push(media(theme), { command: ["eval", lookScript(theme)], take: (r) => void (found.same = said<PageLook>(r).same), failed: missed([], `whether it has two themes${on}`) });

  const takeView = (facts: ViewFacts, theme: Theme, size: SizeName) => {
    views.push({ theme, size, screen: screenOf(size) });
    found.ellipsis = Math.max(found.ellipsis, facts.ellipsis);
    found.over ??= facts.over;
    if (facts.partial) unchecked.push({ kinds: ["covered", "cut", ...(size === "phone" ? ["small" as const] : [])], why: `the end of a very long page (${size} in ${theme})`, size });
    if (facts.untried) unchecked.push({ kinds: ["covered"], why: `whether everything under a bar can be scrolled free (${size} in ${theme})`, size });
    for (const { id: at, ...hit } of facts.hits) faults.push({ ...hit, id: String(at), ...(hit.kind === "zoomed" ? { theme: null, size: null } : { theme, size }) });
  };
  /** Every size in one theme, then what axe is to look at. */
  const viewsOf = (theme: Theme): Plan[] => {
    const plan: Plan[] = [media(theme)];
    for (const size of o.sizes) {
      const view = `${size} in ${theme}`;
      if (!phone) plan.push({ command: ["set", "viewport", ...SIZES[size].map(String)] });
      plan.push({ command: ["eval", viewScript(theme, size === "phone")], take: (r) => takeView(said<ViewFacts>(r), theme, size), failed: missed(["sideways", "covered", "cut", "small", "picture"], view, size) });
      if (o.picture && !phone) plan.push({ command: ["screenshot", o.picture(theme, size)], failed: missed([], `the picture of ${view}`, size) });
    }
    const failed = (why: string) => {
      missed(["contrast"], `contrast in ${theme}${on}`)(why);
      if (theme === first) missed(["name"], `names${on}`)(why);
    };
    const nothing = (suspects: Suspects) => Promise.resolve({ weak: [], unsure: suspects.onPicture });
    const take: Plan["take"] = (r) => {
      const suspects = said<Suspects>(r);
      contrast.set(theme, { suspects, pictures: nothing(suspects), axe: { unsure: 0, first: null } });
    };
    plan.push({ command: ["eval", suspectsScript(theme === first)], take, failed });
    return plan;
  };
  /** Judges the texts over pictures on the last view, which is the one on the screen; the phone's picture is taken only now. */
  const readPicture = async (theme: Theme) => {
    const [seen, size] = [contrast.get(theme), o.sizes.at(-1)!];
    if (!o.picture || !seen || found.moved) return;
    const file = o.picture(theme, size);
    if (phone) await phone.picture(file).catch((e: unknown) => missed([], `the picture of ${size} in ${theme}`)((e as Error).message));
    const { onPicture, width: seenWidth } = seen.suspects;
    seen.pictures = judgeOnPicture(file, seenWidth, onPicture, phone ? PHONE.width * PHONE.scale : seenWidth).catch((e: unknown) => {
      missed([], `texts over pictures in ${theme}${on}`)((e as Error).message);
      return { weak: [], unsure: onPicture };
    });
  };
  /** axe in the theme shown now; nothing to run when the page itself was sure of every text and name. */
  const axeOn = (theme: Theme): Plan[] => {
    const seen = contrast.get(theme);
    if (!seen) return [];
    const { texts, names, unnamed, top } = seen.suspects;
    if (unnamed) unchecked.push({ kinds: ["name"], why: `the names of ${unnamed} more controls or pictures${on}` });
    /** axe calls an element by a selector of its own, so only one that is like none of the first screen's is surely below it. */
    const isBelow = (f: Fault) => {
      const words = f.text.replace(/\s+/g, "");
      return !!top && !top.some((t) => t.name === f.name && (t.text.startsWith(words) || words.startsWith(t.text)));
    };
    const ask = (tags: string, selectors: string[], failed: Plan["failed"]): Plan[] => (!selectors.length ? [] : [{
      command: ["a11y", "--tags", tags, "--selector", selectors.join(",")],
      take: (r) => {
        const axe = readAxe(r as unknown as AxeAnswer, theme);
        faults.push(...axe.faults.map((f) => ({ ...f, below: isBelow(f) })));
        if (tags === CONTRAST_TAG) seen.axe = axe;
      },
      failed,
    }]);
    return [...ask(CONTRAST_TAG, texts, missed(["contrast"], `contrast in ${theme}${on}`)), ...ask(NAME_TAGS, names, missed(["name"], `names${on}`))];
  };
  // Before axe runs: it writes to the page's console itself.
  const readLogs: Plan[] = [
    { command: ["console"], take: (r) => void (logs.console = r.messages as ConsoleEntry[]), failed: missed(["console"], `the console${on}`) },
    { command: ["errors"], take: (r) => void (logs.errors = r.errors as ConsoleEntry[]), failed: missed(["console"], `the script errors${on}`) },
  ];
  const back: Plan[] = [
    media(dark ? "dark" : "light"),
    ...(phone ? [] : [{ command: ["set", "viewport", String(width), String(height), String(scale)] }]),
    { command: ["eval", endScript()], take: (r) => void (found.end = said<PageEnd>(r)) },
  ];
  const readNetwork: Plan = { command: ["network", "requests"], take: (r) => void (logs.requests = r.requests as PageRequest[]), failed: missed(["request"], `the requests${on}`) };

  // Each theme's axe run needs what the views before it found, so there are up to three batches; the last puts the page back.
  let broken = await runPlan(run, id, [...started, ...viewsOf(first), ...readLogs], before ? PAGE_LOAD_MS : undefined);
  await readPicture(first);
  const next = found.same || found.moved ? undefined : second;
  if (!broken && next && views.length) {
    broken = await runPlan(run, id, [...axeOn(first), ...viewsOf(next)]);
    await readPicture(next);
  }
  const last = broken || found.moved || !views.length ? [] : axeOn(next ?? first);
  broken = (await runPlan(run, id, [...last, ...back, readNetwork])) ?? broken;
  if (!found.end) {
    const still = await runPlan(run, id, back); // the batch died on the way: put the page back on its own
    if (still || !found.end) return `${broken ?? NO_PAGE}; the page may still have another size or theme: ${still ?? "it did not answer"}`;
  }
  if (broken) return broken;
  const page = found.page;
  if (page?.href.startsWith("chrome-error:")) return "the page could not be loaded, the browser shows its error page";
  if (page && !/html/.test(page.type)) return `this is no web page but ${page.type}; qc checks web pages only`;
  if (found.moved || found.end.moved) return null;
  if (!page) return found.lost || NO_PAGE;
  if (!views.length) return `${NO_PAGE}: ${unchecked[0]?.why ?? "no view answered"}`;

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
  if (!o.url && faults.some((f) => f.kind === "sideways" && f.size === "phone")) unchecked.unshift({ kinds: [], why: OTHER_PAGE });
  const { began: _, ...about } = page;
  return { page: about, same: found.same, marks: found.same ? [] : found.end.marks, views, faults, counted, over: found.over, unchecked };
}
