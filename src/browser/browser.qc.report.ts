import type { Fault, FaultKind } from "./browser.qc.faults.ts";
import type { Theme } from "./browser.qc.page.ts";
import type { QcRun } from "./browser.qc.ts";

// What `browser qc` says: the faults of all views put together, one line for each, short enough to read at every change.

/** One fault of one element with every view it was seen in; empty lists when it belongs to the page itself. */
export interface Finding {
  kind: FaultKind;
  name: string;
  text: string;
  detail: string;
  themes: Theme[];
  sizes: string[];
}

export interface Sheet { path: string; tokens: number }

const MAX_LINES = 12;
/** So many elements with the same fault in the same views are named; more become one line. */
const MAX_NAMED = 3;
/** Page text is never quoted longer than this. */
const TEXT_MAX = 30;
const LOG_MAX = 80;
const ADDRESS_MAX = 60;
const REASONS_MAX = 3;

/** In this order: what breaks the page first. `fine` is said when there is none of it. */
const KINDS: Record<FaultKind, { say(f: Finding, what: string): string; fine: string }> = {
  sideways: { say: (f, what) => `the page scrolls sideways, ${f.detail}: ${what}`, fine: "nothing scrolls sideways" },
  covered: { say: (f, what) => `covered ${f.detail}: ${what}`, fine: "nothing covered" },
  cut: { say: (f, what) => `text is cut off ${f.detail}: ${what}`, fine: "no cut text" },
  contrast: { say: (f, what) => `hard to read, contrast ${f.detail}: ${what}`, fine: "text is easy to read" },
  small: { say: (f, what) => `too small to tap, ${f.detail} where 24x24 is needed: ${what}`, fine: "controls are big enough to tap" },
  name: { say: (_, what) => `has no name for a screen reader: ${what}`, fine: "every control has a name" },
  picture: { say: (_, what) => `the picture does not load: ${what}`, fine: "no broken pictures" },
  request: { say: (f) => `request failed (${f.detail}): ${cut(f.name, ADDRESS_MAX)}`, fine: "no failed requests" },
  console: { say: (f) => `error in the console: "${cut(f.text, LOG_MAX)}"`, fine: "no errors in the console" },
};
const ORDER = Object.keys(KINDS) as FaultKind[];

const cut = (text: string, max: number) => {
  const all = [...text];
  return all.length > max ? `${all.slice(0, max - 1).join("")}…` : text;
};
const ratio = (f: Pick<Fault, "detail">) => Number.parseFloat(f.detail);

/** The same fault of the same element in several views becomes one; the worst contrast is the one that is told. */
export function mergeFaults(faults: Fault[]): Finding[] {
  const found = new Map<string, Finding>();
  for (const f of faults) {
    const key = `${f.kind} ${f.id}`;
    const one: Finding = found.get(key) ?? { kind: f.kind, name: f.name, text: f.text, detail: f.detail, themes: [], sizes: [] };
    if (f.kind === "contrast" && ratio(f) < ratio(one)) one.detail = f.detail;
    if (f.theme && !one.themes.includes(f.theme)) one.themes.push(f.theme);
    if (f.size && !one.sizes.includes(f.size)) one.sizes.push(f.size);
    found.set(key, one);
  }
  return [...found.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.kind === "contrast" ? ratio(a) - ratio(b) : 0));
}

/** "phone and tablet, dark only", left out where every view (or the only one) has the fault. */
function whereOf(f: Finding, run: QcRun): string {
  const [sizes, themes] = [new Set(run.views.map((v) => v.size)), new Set(run.views.map((v) => v.theme))];
  const size = !f.sizes.length || sizes.size < 2 ? "" : f.sizes.length === sizes.size ? "all sizes" : f.sizes.join(" and ");
  const theme = !f.themes.length || themes.size < 2 ? "" : f.themes.length === themes.size ? "light and dark" : `${f.themes[0]} only`;
  return [size, theme].filter(Boolean).join(", ");
}

const whatOf = (f: Finding) => `${f.name}${f.text ? ` "${cut(f.text, TEXT_MAX)}"` : ""}`;

function faultLines(findings: Finding[], run: QcRun): string[] {
  const groups = Map.groupBy(findings, (f) => `${f.kind}: ${whereOf(f, run)}`);
  const lines = [...groups.values()].flatMap((all) => {
    const named = all.length > MAX_NAMED ? all.slice(0, 1) : all;
    const more = all.length - named.length;
    return named.map((f) => {
      const where = whereOf(f, run);
      return { stands: 1 + more, line: `${where ? `${where}: ` : ""}${KINDS[f.kind].say(f, whatOf(f))}${more ? ` (and ${more} more like it)` : ""}` };
    });
  });
  const kept = lines.length > MAX_LINES ? lines.slice(0, MAX_LINES - 1) : lines;
  const rest = lines.slice(kept.length).reduce((sum, l) => sum + l.stands, 0);
  return [...kept.map((l, i) => `${i + 1}. ${l.line}`), ...(rest ? [`And ${rest} more; --json has them all.`] : [])];
}

/** The kinds that were checked and had no fault. */
function fineLine(findings: Finding[], run: QcRun): string[] {
  const missed = (word: string) => run.unchecked.some((u) => u.startsWith(word));
  const skipped = new Set<FaultKind>([...(run.views.some((v) => v.size === "phone") ? [] : ["small" as const]), ...(missed("the console") ? ["console" as const] : []), ...(missed("contrast in") ? ["contrast" as const] : []), ...(missed("names (") || missed("the names of") ? ["name" as const] : [])]);
  const fine = ORDER.filter((k) => !skipped.has(k) && !findings.some((f) => f.kind === k)).map((k) => KINDS[k].fine);
  return fine.length ? [`Fine: ${fine.join(", ")}.`] : [];
}

/** The page's address without its query, which may hold a key. */
export const addressOf = (href: string) => {
  const u = new URL(href);
  return `${u.origin}${u.pathname}`;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function reportLines(run: QcRun, findings: Finding[], seconds: number, sheet: Sheet | null): string {
  const sizes = [...new Set(run.views.map((v) => v.size))];
  const themes = [...new Set(run.views.map((v) => v.theme))];
  const { page, counted, unchecked, marks } = run;
  const seen = `${sizes.length > 1 ? plural(sizes.length, "size") : sizes[0]}, ${themes.join(" and ")}`;
  const count = [counted.ellipsis ? `${plural(counted.ellipsis, "text")} shortened on purpose` : "", counted.unsure ? `${plural(counted.unsure, "text")} whose contrast cannot be told` : ""].filter(Boolean);
  const reasons = unchecked.slice(0, REASONS_MAX).join("; ") + (unchecked.length > REASONS_MAX ? `; and ${unchecked.length - REASONS_MAX} more` : "");
  return [
    [cut(addressOf(page.href), ADDRESS_MAX * 2), cut(page.title, ADDRESS_MAX), seen, `${seconds.toFixed(1)} s`].filter(Boolean).join(" · "),
    ...(page.empty ? ["The page is empty: it shows no text, picture or control."] : []),
    ...faultLines(findings, run),
    ...(page.empty ? [] : fineLine(findings, run)),
    ...(count.length ? [`Not counted as faults: ${count.join(", ")}.`] : []),
    ...(run.same ? ["No second theme: the page looks the same in light and dark, so it was checked once."] : []),
    ...(marks.length ? [`The page does not follow the system's theme: its own mark (${marks.join(", ")}) was switched and put back.`] : []),
    ...(page.restless ? ["The page never stopped changing; it was checked as it stood after the wait."] : []),
    ...(reasons ? [`Not checked: ${reasons}.`] : []),
    ...(sheet ? [`Picture of ${run.views.length > 1 ? `all ${run.views.length}` : "it"} (${sheet.tokens.toLocaleString("en-US")} tokens): ${sheet.path}`, `One view in full size: the same path with -${run.views[0]!.theme}-${run.views[0]!.size}.png in place of -sheet.jpg.`] : []),
  ].join("\n");
}
