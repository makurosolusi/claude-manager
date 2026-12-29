import type { Fault, FaultKind, Gap, Named } from "./browser.qc.faults.ts";
import type { Theme } from "./browser.qc.page.ts";
import type { QcRun } from "./browser.qc.types.ts";

// What `browser qc` says: the faults of all views put together, one line for each, short enough to read at every change.

/** One fault of one element with every view it was seen in; empty lists when it belongs to the page itself. */
export interface Finding {
  kind: FaultKind;
  name: string;
  text: string;
  detail: string;
  themes: Theme[];
  sizes: string[];
  /** It begins below the first screen in all of those views; left out when that is not so or not known. */
  below?: boolean;
}

export interface Sheet { path: string; tokens: number }

const MAX_LINES = 12;
/** So many elements with the same fault in the same views may have lines of their own; more become one. */
const MAX_NAMED = 3;
/** Page text is never quoted longer than this. */
const TEXT_MAX = 30;
const LOG_MAX = 80;
const ADDRESS_MAX = 60;
const REASONS_MAX = 3;

/** In this order: what breaks the page first. `fine` is said when there is none of it. */
const KINDS: Record<FaultKind, { say(f: Finding, what: string): string; fine?: string }> = {
  zoomed: { say: (f) => `a phone shows the page zoomed out, ${f.detail}` },
  sideways: { say: (f, what) => `the page scrolls sideways, ${f.detail}: ${what}`, fine: "nothing scrolls sideways" },
  covered: { say: (f, what) => `covered ${f.detail}: ${what}`, fine: "nothing covered" },
  cut: { say: (f, what) => `text is cut off ${f.detail}: ${what}`, fine: "no cut text" },
  contrast: { say: (f, what) => `hard to read, contrast ${f.detail}: ${what}`, fine: "text is easy to read" },
  small: { say: (f, what) => `too small to tap, ${f.detail} where 24x24 is needed: ${what}`, fine: "controls are big enough to tap" },
  name: { say: (_, what) => `has no name for a screen reader: ${what}`, fine: "every control has a name" },
  picture: { say: (_, what) => `the picture does not load: ${what}`, fine: "no broken pictures" },
  request: { say: (f) => `request failed (${f.detail}): ${cut(f.name, ADDRESS_MAX)}`, fine: "no failed requests to its own server" },
  console: { say: (f) => `error in the console: "${cut(f.text, LOG_MAX)}"`, fine: "no errors in the console" },
};
export const ALL_KINDS = Object.keys(KINDS) as FaultKind[];

const cut = (text: string, max: number) => {
  const all = [...text];
  return all.length > max ? `${all.slice(0, max - 1).join("")}…` : text;
};
const ratio = (f: Pick<Fault, "detail">) => Number.parseFloat(f.detail);

/** These name no size where every one has them. */
export const isJudgedOnce = (kind: FaultKind) => kind === "contrast" || kind === "name";

/** The same fault of the same element in several views becomes one; the worst contrast is the one that is told. */
export function mergeFaults(faults: Fault[]): Finding[] {
  const found = new Map<string, Finding>();
  /** Seen at every size in one theme: then no size is told, also when the other theme has it at some only. */
  const whole = new Set<string>();
  for (const f of faults) {
    const key = `${f.kind} ${f.id}`;
    const one: Finding = found.get(key) ?? { kind: f.kind, name: f.name, text: f.text, detail: f.detail, themes: [], sizes: [], below: true };
    if (!f.below) delete one.below;
    if (f.kind === "contrast" && ratio(f) < ratio(one)) one.detail = f.detail;
    if (isJudgedOnce(f.kind) && !f.size) whole.add(key);
    if (f.theme && !one.themes.includes(f.theme)) one.themes.push(f.theme);
    if (f.size && !one.sizes.includes(f.size)) one.sizes.push(f.size);
    found.set(key, one);
  }
  for (const key of whole) found.get(key)!.sizes = [];
  return [...found.values()].sort((a, b) => ALL_KINDS.indexOf(a.kind) - ALL_KINDS.indexOf(b.kind) || (a.kind === "contrast" ? ratio(a) - ratio(b) : 0));
}

/** "phone and tablet, dark only", left out where every view (or the only one) has the fault. */
function whereOf(f: Finding, run: QcRun): string {
  const [sizes, themes] = [new Set(run.views.map((v) => v.size)), new Set(run.views.map((v) => v.theme))];
  const size = !f.sizes.length || sizes.size < 2 ? "" : f.sizes.length === sizes.size ? "all sizes" : f.sizes.join(" and ");
  const theme = !f.themes.length || themes.size < 2 ? "" : f.themes.length === themes.size ? "light and dark" : `${f.themes[0]} only`;
  return [size, theme].filter(Boolean).join(", ");
}

/** What a person sees first, then what the code calls it. */
const whatOf = (f: Named) => `${f.text ? `"${cut(f.text, TEXT_MAX)}" ` : ""}(${f.name})`;

/** Elements told in one line: `f` is the first of them, with the views of all; `stands` is how many they are. */
interface Look { f: Finding; stands: number }

/** What is on the first screen comes before what is further down, and then the lowest contrast. */
const inOrder = ({ f: a }: Look, { f: b }: Look) =>
  ALL_KINDS.indexOf(a.kind) - ALL_KINDS.indexOf(b.kind) || Number(!!a.below) - Number(!!b.below) || (a.kind === "contrast" ? ratio(a) - ratio(b) : 0);

/** An error of the console has no element: its words are what tells it from another. */
const lookOf = (f: Finding) => [f.kind, f.name, f.detail, f.kind === "console" ? f.text : ""].join("\n");
const isPicture = (f: Finding) => /^img\b/.test(f.name);

/** All of one look as one, seen wherever any of them is; no size or theme is told when one of them tells none. */
function lookFrom(all: Finding[], { views }: QcRun): Look {
  const every = <T>(of: (f: Finding) => T[], known: T[]) => (all.some((f) => !of(f).length) ? [] : [...new Set(known)].filter((v) => all.some((f) => of(f).includes(v))));
  const [f, sizes] = [all[0]!, every((one) => one.sizes, views.map((v) => v.size as string))];
  const isWhole = isJudgedOnce(f.kind) && views.every((v) => sizes.includes(v.size));
  return { stands: all.length, f: { ...f, sizes: isWhole ? [] : sizes, themes: every((one) => one.themes, views.map((v) => v.theme)), below: all.every((one) => one.below) } };
}

/** The lines there is room for, in their order: the first of every kind, then the others from the top. */
function keptOf(lines: Look[]): Look[] {
  if (lines.length <= MAX_LINES) return lines;
  const firsts = new Set(Map.groupBy(lines, (l) => l.f.kind).values().map((all) => all[0]!));
  const kept = new Set([...firsts, ...lines.filter((l) => !firsts.has(l))].slice(0, MAX_LINES - 1)); // one is for the rest
  return lines.filter((l) => kept.has(l));
}

function faultLines(findings: Finding[], run: QcRun): string[] {
  const sorted = findings.map((f) => ({ f, stands: 1 })).sort(inOrder).map((l) => l.f);
  const looks = [...Map.groupBy(sorted, lookOf).values()].map((all) => lookFrom(all, run)).sort(inOrder);
  const groups = Map.groupBy(looks, ({ f }) => `${f.kind}: ${whereOf(f, run)}${f.kind === "name" && isPicture(f) ? " picture" : ""}`);
  const lines = [...groups.values()].flatMap((all) => {
    const stands = all.reduce((sum, l) => sum + l.stands, 0);
    return stands > MAX_NAMED ? [{ stands, f: { ...all[0]!.f, below: all.every((l) => l.f.below) } }] : all;
  }).sort(inOrder);
  const kept = keptOf(lines);
  const rest = findings.length - kept.reduce((sum, l) => sum + l.stands, 0);
  const told = kept.map(({ f, stands }, i) => {
    const where = whereOf(f, run);
    return `${i + 1}. ${where ? `${where}: ` : ""}${KINDS[f.kind].say(f, whatOf(f))}${stands > 1 ? ` (and ${stands - 1} more like it)` : ""}${f.below ? ", further down the page" : ""}`;
  });
  return [...told, ...(rest ? [`And ${rest} more; --json has them all.`] : [])];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Everything that was not judged to the end, each with the kinds it leaves open: the one place "Fine" and "Not judged" go by. */
export function gapsOf(run: QcRun): Gap[] {
  const { unsure, onPictures, first, pictures, requests } = run.counted;
  const { page, over } = run;
  return [
    ...(page.empty || page.loading ? [{ kinds: ALL_KINDS, why: "" }] : []), // each has a line of its own
    ...(over ? [{ kinds: ["covered", "contrast"] as FaultKind[], why: "" }] : []),
    ...(pictures ? [{ kinds: ["picture"] as FaultKind[], why: `${plural(pictures, "picture")} still loading` }] : []),
    ...(requests ? [{ kinds: ["request"] as FaultKind[], why: `${plural(requests, "request")} to its own server without an answer yet` }] : []),
    ...(unsure ? [{ kinds: ["contrast"] as FaultKind[], why: `contrast of ${plural(unsure, "text")}${onPictures === unsure ? " over pictures" : ""}${first ? `, first ${whatOf(first)}` : ""}` }] : []),
    ...(run.views.some((v) => v.size === "phone") ? [] : [{ kinds: ["small"] as FaultKind[], why: "" }]), // asked for without a phone
    ...(run.faults.some((f) => f.kind === "zoomed") ? [{ kinds: ["sideways", "small"] as FaultKind[], why: "" }] : []), // that fault says why
    ...run.unchecked,
  ];
}

/** The kinds that were judged to the end and had no fault. */
function fineLine(findings: Finding[], gaps: Gap[]): string[] {
  const open = new Set(gaps.flatMap((g) => g.kinds));
  const fine = ALL_KINDS.filter((k) => !open.has(k) && !findings.some((f) => f.kind === k)).flatMap((k) => KINDS[k].fine ?? []);
  return fine.length ? [`Fine: ${fine.join(", ")}.`] : [];
}

/** The page's address without its query, which may hold a key. Of the part after "#" only a route of the app stays. */
export const addressOf = (href: string) => {
  const u = new URL(href);
  if (u.origin === "null") return href.split(/[?#,]/)[0]!; // about:blank, data:
  return `${u.origin}${u.pathname}${/^#!?\//.test(u.hash) ? u.hash.split("?")[0] : ""}`;
};

export function reportLines(run: QcRun, findings: Finding[], seconds: number, sheet: Sheet | null): string {
  const sizes = [...new Set(run.views.map((v) => v.size))];
  const themes = [...new Set(run.views.map((v) => v.theme))];
  const { page, counted, marks, over } = run;
  const seen = sizes.length ? `${sizes.length > 1 ? plural(sizes.length, "size") : sizes[0]}, ${themes.join(" and ")}` : "";
  const gaps = gapsOf(run);
  const whys = gaps.map((g) => g.why).filter(Boolean);
  const reasons = whys.slice(0, REASONS_MAX).join("; ") + (whys.length > REASONS_MAX ? `; and ${whys.length - REASONS_MAX} more` : "");
  return [
    [cut(addressOf(page.href), ADDRESS_MAX * 2), cut(page.title, ADDRESS_MAX), seen, `${seconds.toFixed(1)} s`].filter(Boolean).join(" · "),
    ...(page.empty ? ["The page is empty: it shows no text, picture or control."] : []),
    ...(page.loading ? [`The page was still loading after ${Math.round(page.loading)} s; it was checked as it stood.`] : []),
    ...(over ? [`A ${over.kind} ("${cut(over.label, ADDRESS_MAX)}") lies over the page; what is behind it was not judged. ${over.kind === "dialog" ? "Answer" : "Close"} it and run qc again.`] : []),
    ...faultLines(findings, run),
    ...fineLine(findings, gaps),
    ...(reasons ? [`Not judged: ${reasons}.`] : []),
    ...(counted.ellipsis ? [`Not counted as faults: ${plural(counted.ellipsis, "text")} shortened on purpose.`] : []),
    ...(run.same ? ["No second theme: the page looks the same in light and dark, so it was checked once."] : []),
    ...(marks.length ? [`The page does not follow the system's theme: its own mark (${marks.join(", ")}) was switched and put back.`] : []),
    ...(page.restless ? ["The page never stopped changing; it was checked as it stood after the wait."] : []),
    ...(sheet ? [`Picture of the first screen${run.views.length > 1 ? ` of all ${run.views.length} views` : ""} (${sheet.tokens.toLocaleString("en-US")} tokens): ${sheet.path}`, `One view in full size: the same path with -${run.views[0]!.theme}-${run.views[0]!.size}.png in place of -sheet.jpg.`] : []),
  ].join("\n");
}
