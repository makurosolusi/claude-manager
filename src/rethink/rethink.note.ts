import { redactSecrets } from "../policy/secret.redact.ts";
import { complaintAfter, STUCK_WINDOW_MS, triedBefore } from "./rethink.rule.ts";
import type { Estimates, Facts, Note, Round, Source, Stuck, Trial, Way, WayState } from "./rethink.types.ts";

// The note of "thinking again" (docs/plans/rethink-t2256.md, "The note") and the texts made from it. Pure: the clock is an argument.

const NOTE_MAX = 100_000;
const OWN_TEXT_MIN = 40;
export const QUOTE_MAX = 200;
export const HELD_MAX = 900;
export const HELPER_MAX = 900;
const NAME_MAX = 160;
const WORKS_MAX = 250;
const STOP_MAX = 200;
const LINKS_MIN = 3;
const LINKS_MAX = 20;
const SITES_MIN = 2;
const WAYS_MIN = 3;
const WAYS_MAX = 12;
/** Open ways a held text gives the command for. */
const OFFERED_MAX = 3;
/** Results needed before the record says anything. */
const RECORD_MIN = 3;
/** Messages and tries the template shows; older ones are only counted. */
const SHOWN_MAX = 40;
const GOAL_MAX = 160;
const PATH_MAX = 80;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WINDOW_TEXT = `${STUCK_WINDOW_MS / HOUR} h`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const WHY = "Why those tries did not cure it";
const ROOT = "Root cause now";
const NEWS = "New from the internet";
const WAYS = "Ways";
const TRIAL = "First trial";

/** What the template leaves to fill in; left as it is, it counts as nothing written. */
const BLANK = {
  why: "<what they had in common, and why the trouble came back>", root: "<where it really starts>",
  date: "<yyyy-mm-dd>", link: "<https link>", says: "<what it teaches us>",
  name: "<name>", chance: "<0 to 100>", cost: "<time>", proof: "<what would show soonest that it fails or works>",
  way: "<number>", works: "<a check that fails now and passes after>", stop: "<time, tries or result that ends it>",
};
const BLANKS = new RegExp(Object.values(BLANK).map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");

const flat = (s: string): string => s.replace(/\s+/g, " ").trim();
const cut = (s: string, max: number): string => { const f = flat(s); return f.length > max ? `${f.slice(0, max - 1)}…` : f; };
const two = (n: number): string => String(n).padStart(2, "0");
const when = (at: number): string => { const d = new Date(at); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const span = (ms: number): string => (ms < HOUR ? `${Math.max(1, Math.round(ms / MIN))} min` : ms < 2 * DAY ? `${Math.round(ms / HOUR)} h` : `${Math.round(ms / DAY)} days`);
const isoDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** "Your estimates so far: said 65 % on average, 3 of 8 worked."; null before there are three results. */
export const recordLine = (e: Estimates): string | null => (e.n < RECORD_MIN ? null : `Your estimates so far: said ${Math.round(e.said)} % on average, ${e.worked} of ${e.n} worked.`);

const newestOf = <T>(all: readonly T[], line: (x: T) => string): string[] => [
  ...(all.length > SHOWN_MAX ? [`(${all.length - SHOWN_MAX} older left out)`] : []), ...all.slice(-SHOWN_MAX).map(line)];

function howItEnded(facts: Facts, r: Round): string {
  const bad = complaintAfter(facts, r);
  const end = r.outcome === "verified" || r.outcome === "unverified" ? "done" : (r.outcome ?? "done");
  return `ended ${end}${r.failedAt !== null && r.outcome !== "failed" ? ", later judged failed" : ""}${bad ? `; he said it was still wrong ${span(bad.at - r.endedAt!)} later` : ""}`;
}

/** The note to fill in, with everything the app knows filled in already. `failed`: ways of the last note that did not work. */
export function template(ref: string, facts: Facts, record: Estimates, failed: readonly string[] = []): string {
  const way = (n: number, mark = "") => `${n}. ${BLANK.name} |${mark} chance: ${BLANK.chance} % | cost: ${BLANK.cost} | cheapest proof: ${BLANK.proof}`;
  const estimates = recordLine(record);
  return [
    `# Rethink ${ref}: ${cut(facts.request?.title ?? "", QUOTE_MAX)}`,
    "## What he still sees", ...newestOf(facts.words, (w) => `> ${when(w.at)} "${cut(w.text, QUOTE_MAX)}"`),
    "## What was tried", ...newestOf(facts.rounds.filter((r) => r.onRequest && r.endedAt !== null), (r) => `- ${when(r.at)} ${r.role}${r.model ? ` (${r.model})` : ""}: ${cut(r.goal, GOAL_MAX)} -> ${howItEnded(facts, r)}`),
    `## ${WHY}`, ...(failed.length > 1 ? [`? Two ways failed (${failed.map((f) => cut(f, 80)).join("; ")}). Which belief do they share?`] : []), BLANK.why,
    `## ${ROOT}`, BLANK.root,
    `## ${NEWS}`, ...Array.from({ length: LINKS_MIN }, () => `- ${BLANK.date} ${BLANK.link}: ${BLANK.says}`),
    `## ${WAYS}`,
    "? Where does this start, and can it be solved there?",
    "? Can the thing that breaks be left out altogether?",
    "? Who solved the same problem in another field or product?",
    "? What exists since this year that did not exist when we chose this way?",
    ...(estimates ? [`? ${estimates}`] : []),
    way(1), way(2), way(3, " unusual |"),
    `## ${TRIAL}`, `Way: ${BLANK.way}`, `Works when: ${BLANK.works}`, `Stop when: ${BLANK.stop}`, "",
  ].join("\n");
}

type Section = "why" | "root" | "news" | "ways" | "trial" | "known";
const HEADINGS: [RegExp, Section][] = [[/^why\b/i, "why"], [/^root cause\b/i, "root"], [/^new from\b/i, "news"], [/^ways\b/i, "ways"], [/^first trial\b/i, "trial"], [/^what (?:he|was)\b/i, "known"]];

/** The lines under each heading; hints ("? …"), blank lines and what was left to fill in are taken out. */
function sectionsOf(text: string): Record<Section, string[]> {
  const out: Record<Section, string[]> = { why: [], root: [], news: [], ways: [], trial: [], known: [] };
  let at: Section = "known";
  for (const raw of text.replaceAll("\r", "").split("\n")) {
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(raw)?.[1];
    const next = heading === undefined ? undefined : HEADINGS.find(([re]) => re.test(heading.replace(/^[\d.*\s]+/, "")))?.[1];
    if (next) at = next;
    else if (raw.trim() && !/^\s*\?\s/.test(raw)) out[at].push((heading ?? raw).replace(BLANKS, ""));
  }
  return out;
}

const URLS = /\b(?:[a-z][a-z0-9+.-]{1,15}:\/\/|(?:javascript|data|file|mailto):)[^\s<>"'`|]+/gi;

/** The link without what a sentence or a list puts behind it. */
function trimmed(url: string): string {
  let u = url;
  for (;;) {
    if (/[.,;:!?*_\]]$/.test(u) || (u.endsWith(")") && u.split(")").length > u.split("(").length)) u = u.slice(0, -1);
    else return u;
  }
}

/** Not a page of the internet: this machine, a private network, or an address without a name. */
function isLocal(host: string): boolean {
  if (host.startsWith("[")) return true;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!ip) return !host.includes(".") || /\.(?:localhost|local|internal|lan|home|home\.arpa)$/.test(host);
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
}

/** An address a name was looked up as that stays in this network: private, loopback or link-local, in IPv4 or IPv6. */
export function isInside(address: string): boolean {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  return v4 ? isLocal(v4) : /^(?:::1?$|::ffff:[\da-f]+:|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/i.test(address);
}

/** What is wrong with a link before it is opened; null for a public https page. */
export function linkFault(url: string): string | null {
  const u = URL.parse(url);
  if (u?.protocol !== "https:") return `${cut(url, QUOTE_MAX)} cannot be used: give a link that starts with https://.`;
  if (u.port) return `${cut(url, QUOTE_MAX)} names a port of its own: give a page on the normal https port.`;
  return isLocal(u.hostname.replace(/\.+$/, "")) ? `${cut(url, QUOTE_MAX)} is an address inside this network: give a page on the internet.` : null;
}

/** The day of a line, when it is in the calendar and not ahead. */
function dayIn(text: string, now: number): string | null {
  for (const [day] of text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) {
    const at = Date.parse(`${day}T00:00:00Z`);
    if (Number.isFinite(at) && isoDay(at) === day && at <= now + DAY) return day;
  }
  return null;
}

/** Each distinct link with the text of its item; a line without a link goes on with the one before. */
function sourcesIn(lines: readonly string[], now: number): (Omit<Source, "date"> & { date: string | null })[] {
  const items: { urls: string[]; text: string }[] = [];
  for (const line of lines) {
    const urls = (line.match(URLS) ?? []).map(trimmed);
    if (urls.length) items.push({ urls, text: line });
    else if (items.length) items.at(-1)!.text += ` ${line}`;
  }
  const seen = new Set<string>();
  return items.flatMap(({ urls, text }) => {
    const rest = urls.reduce((t, u) => t.replace(u, " "), text);
    const date = dayIn(rest, now);
    const says = flat(rest.replace(date ?? "", " ")).replace(/\[([^\]]*)\]\s*\(\s*\)/g, "$1").replace(/^\d{1,2}[.)]\s/, "").replace(/^[\s\-*+:.,;()[\]|]+/, "").trim();
    return urls.filter((u) => !seen.has(u) && seen.add(u)).map((url) => ({ date, url, says }));
  });
}

const siteOf = (url: string): string => {
  const parts = (URL.parse(url)?.hostname ?? url).split(".");
  return parts.slice(/^(?:co|com|ac|go|or|net|org|gov|edu)$/.test(parts.at(-2) ?? "") && parts.at(-1)!.length === 2 ? -3 : -2).join(".");
};

function newsProblems(found: ReturnType<typeof sourcesIn>, now: number): string[] {
  const out: string[] = [];
  if (found.length < LINKS_MIN) out.push(`"${NEWS}" needs three links or more and has ${found.length}: write each as "- 2026-11-12 https://...: what it teaches us".`);
  if (found.length > LINKS_MAX) out.push(`"${NEWS}" has ${found.length} links: keep the ${LINKS_MAX} that taught you most.`);
  for (const s of found.slice(0, LINKS_MAX)) { const f = linkFault(s.url); if (f) out.push(f); }
  const sites = new Set(found.map((s) => siteOf(s.url)));
  if (found.length > 1 && sites.size < SITES_MIN) out.push(`All links are from ${[...sites][0]}: add one from another site.`);
  const undated = found.filter((s) => !s.date);
  if (undated.length) out.push(`Write the day it was published (yyyy-mm-dd, not ahead of today) before ${undated.slice(0, LINKS_MAX).map((s) => cut(s.url, 100)).join(", ")}.`);
  const year = new Date(now);
  year.setUTCFullYear(year.getUTCFullYear() - 1);
  const dated = found.filter((s) => s.date);
  if (dated.length && !dated.some((s) => s.date! >= isoDay(year.getTime()))) out.push(`No link is from the last 12 months: add one from ${isoDay(year.getTime())} or later.`);
  return out;
}

type Draft = { given: number | null; name: string; chance: number | null; cost: string; proof: string; unusual: boolean };

const PART = {
  chance: /^chance\b\s*[:=]?[^\d%-]{0,15}(\d{1,3}(?:[.,]\d+)?)\s*%?/i,
  percent: /^~?\s*(\d{1,3}(?:[.,]\d+)?)\s*%(?:\s*chance)?$/i,
  cost: /^costs?\b\s*[:=]?\s*(.*)$/i,
  proof: /^(?:cheapest\s+)?proof\b\s*[:=]?\s*(.*)$/i,
  unusual: /^\(?unusual\)?(?:\s*[:=]\s*(?:yes|true))?\s*[.!]?$/i,
};
const LABEL = /^(?:chance|costs?|(?:cheapest\s+)?proof|unusual)\s*(?:[:=]|$)/i;

/** Puts one part of a way where it belongs; the first one without a label is its name, a later one goes on with what came before. */
function addPart(d: Draft, part: string, last: "name" | "cost" | "proof"): "name" | "cost" | "proof" {
  const labelled = d.name !== "" || LABEL.test(part);
  const chance = PART.percent.exec(part) ?? (labelled ? PART.chance.exec(part) : null);
  if (chance) d.chance = Number(chance[1]!.replace(",", "."));
  else if (PART.unusual.test(part)) d.unusual = true;
  else if (labelled && /^chance\b/i.test(part)) return last; // no number in it: reported as missing
  else {
    const [key, text] = labelled && PART.cost.test(part) ? (["cost", PART.cost.exec(part)![1]!] as const) : labelled && PART.proof.test(part) ? (["proof", PART.proof.exec(part)![1]!] as const) : ([d.name ? last : "name", part] as const);
    d[key] = [d[key], flat(text)].filter(Boolean).join(" ");
    return key;
  }
  return last;
}

function waysIn(lines: readonly string[]): (Omit<Way, "chance"> & { chance: number | null })[] {
  const drafts: Draft[] = [];
  let depth = 0;
  let last: "name" | "cost" | "proof" = "name";
  for (const raw of lines) {
    const line = raw.replaceAll("**", "");
    const [, indent, num, bullet, rest] = /^(\s*)(?:(?:way\s+)?(\d{1,3})[.):](?:\s+|$)|([-*+])\s+)?(.*)$/i.exec(line)!;
    const text = rest!.trim();
    const starts = (num !== undefined || bullet !== undefined) && (!drafts.length || indent!.length <= depth) && (num !== undefined || !LABEL.test(text.split("|")[0]!.trim()));
    if (starts) {
      if (!drafts.length) depth = indent!.length;
      drafts.push({ given: num === undefined ? null : Number(num), name: "", chance: null, cost: "", proof: "", unusual: false });
      last = "name";
    }
    const d = drafts.at(-1);
    if (d) for (const part of text.split("|").map((p) => p.trim()).filter((p) => p && p !== "%")) last = addPart(d, part, last);
  }
  const written = drafts.filter((d) => d.name || d.chance !== null || d.cost || d.proof);
  const given = new Set(written.map((d) => d.given));
  const keep = given.size === written.length && !given.has(null);
  return written.map(({ given: g, name, ...d }, i) => ({ ...d, n: keep ? g! : i + 1, name: flat(name.replace(/\(unusual\)/i, " ")), unusual: d.unusual || /\(unusual\)/i.test(name) }));
}

const list = (parts: readonly string[]): string => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!);

function wayProblems(ways: ReturnType<typeof waysIn>): string[] {
  const out: string[] = [];
  if (ways.length < WAYS_MIN) out.push(`"${WAYS}" needs three ways or more, one of them marked unusual, and has ${ways.length}.`);
  else if (!ways.some((w) => w.unusual)) out.push('No way is marked "unusual": add one from another side, also when nobody built it before.');
  if (ways.length > WAYS_MAX) out.push(`"${WAYS}" has ${ways.length} ways: keep the best ${WAYS_MAX}.`);
  for (const w of ways.slice(0, WAYS_MAX)) {
    const needs = [...(!w.name || w.name.length > NAME_MAX ? [`a name of at most ${NAME_MAX} characters`] : []), ...(w.chance === null || w.chance > 100 ? ["a chance (0 to 100 %)"] : []),
      ...(w.cost ? [] : ["a cost"]), ...(w.proof ? [] : ["a cheapest proof"])];
    if (needs.length) out.push(`Way ${w.n}${w.name ? ` (${cut(w.name, 60)})` : ""} needs ${list(needs)}.`);
  }
  return out;
}

function trialIn(lines: readonly string[]): { way: number | null; worksWhen: string; stopWhen: string } {
  const t = { way: "", works: "", stop: "" };
  let at: keyof typeof t | null = null;
  for (const line of lines) {
    const [, label, rest] = /^[\s\-*+]*(way|works when|stop when)\b[\s*]*:?[\s*]*(.*)$/i.exec(line) ?? [];
    if (label) at = label.toLowerCase().split(" ")[0] as keyof typeof t;
    if (at) t[at] = flat(`${t[at]} ${label ? rest : line}`);
  }
  const n = /\d{1,3}/.exec(t.way)?.[0];
  return { way: n === undefined ? null : Number(n), worksWhen: t.works, stopWhen: t.stop };
}

function trialProblems(t: ReturnType<typeof trialIn>, ways: readonly { n: number }[]): string[] {
  return [
    ...(ways.some((w) => w.n === t.way) ? [] : [`"${TRIAL}" needs "Way:" with the number of a way in your list.`]),
    ...(t.worksWhen && t.worksWhen.length <= WORKS_MAX ? [] : [`"Works when:" needs a check that fails now and passes after, in at most ${WORKS_MAX} characters.`]),
    ...(t.stopWhen && t.stopWhen.length <= STOP_MAX ? [] : [`"Stop when:" needs the time, the tries or the result that ends it, in at most ${STOP_MAX} characters.`]),
  ];
}

/** The note as written, secrets masked, or every problem it has: each one a sentence that says what to write. */
export function parseNote(raw: string, now: number): { note: Note } | { problems: string[] } {
  if (raw.length > NOTE_MAX) return { problems: [`The note has ${raw.length} characters: keep it under ${NOTE_MAX}.`] };
  const s = sectionsOf(redactSecrets(raw));
  const [why, rootCause] = [s.why.join("\n").trim(), s.root.join("\n").trim()];
  const sources = sourcesIn(s.news, now);
  const ways = waysIn(s.ways);
  const trial = trialIn(s.trial);
  const problems = [
    ...(flat(why).length > OWN_TEXT_MIN ? [] : [`"${WHY}" needs more than ${OWN_TEXT_MIN} characters: say what the tries had in common and why the trouble came back.`]),
    ...(flat(rootCause).length > OWN_TEXT_MIN ? [] : [`"${ROOT}" needs more than ${OWN_TEXT_MIN} characters: say where it really starts.`]),
    ...newsProblems(sources, now), ...wayProblems(ways), ...trialProblems(trial, ways),
  ];
  if (problems.length) return { problems };
  return { note: { why, rootCause, sources: sources as Source[], ways: ways as Way[], firstTrial: trial as Trial } };
}

/** The links of a note that may be opened, also when the note has problems. */
export function linksIn(raw: string): string[] {
  if (raw.length > NOTE_MAX) return [];
  return sourcesIn(sectionsOf(redactSecrets(raw)).news, 0).map((s) => s.url).slice(0, LINKS_MAX).filter((u) => linkFault(u) === null);
}

/** What the manager reads when a coder is not started: why, what still works, and the commands; the skip only while it is taken. */
export function heldText(stuck: Stuck, ref: string, canSkip: boolean): string {
  const text = (quote: number): string => {
    const why: string[] = [];
    const said = stuck.words.slice(-2).map((w) => `${when(w.at)} "${cut(w.text, quote)}"`).join("; ");
    if (stuck.words.length) why.push(`He said ${stuck.words.length > 1 ? `${stuck.words.length} times ` : ""}after work had ended that it is still wrong: ${said}.`);
    if (stuck.failed.length) why.push(`${stuck.failed.length} rounds on this matter failed within ${WINDOW_TEXT}: ${stuck.failed.slice(-2).map((f) => `${when(f.at)} ${f.role}, ${cut(f.goal, quote / 2)}`).join("; ")}.`);
    if (stuck.file) why.push(`${stuck.file.path.slice(-PATH_MAX)} was already repaired ${stuck.file.times} times within ${WINDOW_TEXT}, and this is one more repair.`);
    return [
      `Not started: ${ref} is going round in circles.`, ...why,
      "Think again before the next patch, from another side and with what is new on the internet:",
      `claude-manager rethink new --task ${ref}  (prints a note to fill in and save; then start a new coder)`,
      "Without a note you can still start a researcher, architect, debugger or reviewer.",
      ...(canSkip ? [`Not a loop, a new wish for instance? claude-manager rethink skip --task ${ref} --why "…"`] : []),
    ].join("\n");
  };
  return [QUOTE_MAX, 140, 100, 60].map(text).find((t) => t.length <= HELD_MAX) ?? text(30); // the commands are never cut
}

/** What the manager reads when a way failed and none is on trial: what did not work, and the command that lets a coder start again. */
export function spentText(note: { ways: readonly (Way & { state: WayState; learned?: string })[] }, which: "next" | "new", ref: string): string {
  const failed = note.ways.filter((w) => w.state === "failed");
  const text = (size: number): string => [
    which === "next" ? `Not started: ${ref} has no way on trial.`
      : `Not started: ${failed.length > 1 ? `${failed.length} ways` : "the only way left"} of the note of ${ref} did not work.`,
    ...failed.map((w) => `Did not work: ${cut(w.name, size)}${w.learned ? ` (${cut(w.learned, size)})` : ""}.`),
    ...(which === "next" ? [
      "Put another way of its note on trial, then start a new coder; it is told the way and what failed:",
      ...note.ways.filter((w) => w.state === "open").slice(0, OFFERED_MAX).map((w) => `claude-manager rethink try --task ${ref} --way ${w.n}  (${cut(w.name, size)}, chance ${w.chance} %)`),
    ] : [
      "Think again before the next patch, from another side and with what is new on the internet:",
      `claude-manager rethink new --task ${ref}  (prints a note to fill in and save; then start a new coder)`,
    ]),
    "Without one you can still start a researcher, architect, debugger or reviewer.",
    `Other work on this request? claude-manager rethink skip --task ${ref} --why "…"`,
  ].join("\n");
  return [QUOTE_MAX, 140, 100, 60].map(text).find((t) => t.length <= HELD_MAX) ?? text(30); // the commands are never cut
}

/** What the fresh helper gets at its start: the way on trial, when it works, when to stop, and what did not cure it. The oldest tries go first when it gets long. */
export function forHelper(note: { ways: readonly (Way & { state?: WayState; learned?: string })[]; firstTrial: Trial }, facts: Facts): string {
  const way = note.ways.find((w) => w.state === "trying") ?? note.ways.find((w) => w.n === note.firstTrial.way);
  const head = [
    "Earlier patches did not cure this. You try another way; do not go on with them.",
    `The way on trial: ${way?.name ?? ""}`, `Works when: ${note.firstTrial.worksWhen}`, `Stop when: ${note.firstTrial.stopWhen}`,
  ].join("\n");
  const tries = [
    ...triedBefore(facts).map((r) => `- ${when(r.at)} ${r.role}: ${cut(r.goal, 100)}`),
    ...note.ways.filter((w) => w.state === "failed").map((w) => `- ${cut(w.name, 80)}${w.learned ? `: ${cut(w.learned, 100)}` : ""}`),
  ];
  if (!tries.length) return head;
  for (let from = 0; from <= tries.length; from++) {
    const text = [head, "Tried before, did not cure it:", ...(from ? [`- (${from} older)`] : []), ...tries.slice(from)].join("\n");
    if (text.length <= HELPER_MAX) return text;
  }
  return head;
}
