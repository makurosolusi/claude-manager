import { isAdHost } from "./browser.adblock.ts";
import type { PageStart, Theme } from "./browser.qc.page.ts";
import type { HitKind } from "./browser.qc.types.ts";

// Faults of `browser qc` that agent-browser itself knows: contrast and names from its axe-core, errors in the console, failed
// requests. Each becomes the same shape as a fault the page measured.

export type FaultKind = HitKind | "contrast" | "name" | "console" | "request";

export interface Named {
  name: string;
  /** Text of the page, not yet cut: it is masked first. */
  text: string;
}

/** What was not judged to the end, and which kinds of fault therefore cannot be called absent. */
export interface Gap {
  kinds: FaultKind[];
  why: string;
  /** Set when it is about the view of this size alone. */
  size?: string;
}

export interface Fault extends Named {
  kind: FaultKind;
  /** The same for one element in every view. */
  id: string;
  detail: string;
  /** Null when the fault belongs to the page, not to a theme or size. */
  theme: Theme | null;
  size: string | null;
  src?: string;
  /** It begins below the first screen; left out when that is not known. */
  below?: boolean;
}

interface AxeNode { html?: string; target?: unknown[]; failureSummary?: string }
interface AxeRule { id: string; nodeCount?: number; nodes?: AxeNode[] }
export interface AxeAnswer { violations?: AxeRule[]; incomplete?: AxeRule[] }
export interface ConsoleEntry { type?: string; text?: string }
export interface PageRequest { url: string; method?: string; status?: number; error?: string; resourceType?: string; requestId?: string; timestamp: number }

const NAME_RULES = new Set(["button-name", "input-button-name", "link-name", "label", "select-name", "image-alt"]);
const RATIO_RE = /contrast of ([\d.]+)[\s\S]*?ratio of ([\d.]+):1/;
/** A whole tag, with any ">" in its quotes; axe cuts long pieces, so the last one may have no end. */
const TAG_RE = /<(?:"[^"]*"|'[^']*'|[^>"'])*(?:>|["'][\s\S]*$|$)/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", "#39": "'" };
/** The console keeps this many entries; a full one says nothing about which are new. */
const LOG_MAX = 1000;
/** A request may be stamped slightly before the page says it began. */
const SLACK_MS = 50;

const decode = (s: string) => s.replace(/&(#39|\w+);/g, (all, name: string) => ENTITIES[name] ?? all);

/** Tag with id or first class, and the text, from the piece of HTML axe quotes. */
export function nameOf(html: string): Named {
  const open = /^<([\w-]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)/.exec(html.trim());
  if (!open) return { name: "element", text: "" };
  const attr = (n: string) => decode(new RegExp(`\\s${n}\\s*=\\s*"([^"]*)"`).exec(open[2]!)?.[1] ?? "");
  const plain = (v: string | undefined) => (v && /^[A-Za-z][\w-]*$/.test(v) ? v : "");
  const [id, cls] = [plain(attr("id")), attr("class").split(/\s+/).find((c) => plain(c))];
  const inner = decode(html.replace(/<(style|script)[\s\S]*?<\/\1>/g, " ").replace(TAG_RE, " "));
  let text = attr("type") === "password" ? "" : inner.trim() || attr("aria-label") || attr("placeholder") || attr("title");
  if (!/>\s*$/.test(html) && html.lastIndexOf(">") > html.lastIndexOf("<")) text = text.replace(/\S*$/, ""); // axe cut it here: half a word may be half a secret
  return { name: `${open[1]!.toLowerCase()}${id ? `#${id}` : cls ? `.${cls}` : ""}`, text: text.replace(/\s+/g, " ").trim() };
}

/** Contrast and missing names. What axe cannot tell is only counted; a frame inside the page is not the page's own. */
export function readAxe(axe: AxeAnswer, theme: Theme): { faults: Fault[]; unsure: number; first: Named | null } {
  const faults: Fault[] = [];
  for (const rule of axe.violations ?? []) {
    const kind = rule.id === "color-contrast" ? "contrast" : NAME_RULES.has(rule.id) ? "name" : null;
    if (!kind) continue;
    for (const node of rule.nodes ?? []) {
      if ((node.target?.length ?? 0) > 1) continue;
      const ratio = RATIO_RE.exec(node.failureSummary ?? "");
      if (kind === "contrast" && !ratio) continue;
      faults.push({ kind, id: JSON.stringify(node.target ?? node.html), ...nameOf(node.html ?? ""), detail: ratio ? `${ratio[1]} where ${ratio[2]} is needed` : "", theme: kind === "contrast" ? theme : null, size: null });
    }
  }
  const unsure = axe.incomplete?.find((r) => r.id === "color-contrast");
  return { faults, unsure: unsure?.nodeCount ?? 0, first: unsure?.nodes?.[0] ? nameOf(unsure.nodes[0].html ?? "") : null };
}

const isWeb = (u: string) => /^https?:/.test(u);
const since = (r: PageRequest, page: PageStart) => r.timestamp >= page.began - SLACK_MS;

/** Failed requests of the page's own origin, one for each address; not the icon, nor a picture already told. */
export function readRequests(all: PageRequest[], page: PageStart, told: Set<string>): Fault[] {
  const origin = new URL(page.href).origin;
  const bad = all.filter((r) => isWeb(r.url) && since(r, page) && ((r.status ?? 0) >= 400 || (r.error && !/ABORTED/.test(r.error))) && !told.has(r.url) && new URL(r.url).origin === origin && !r.url.endsWith("/favicon.ico"));
  const once = new Map(bad.map((r) => [`${r.method ?? "GET"} ${new URL(r.url).pathname}`, r]));
  return [...once].map(([name, r]) => ({ kind: "request" as const, id: name, name, text: "", detail: r.status ? String(r.status) : (r.error ?? ""), theme: null, size: null }));
}

/** How many requests to the page's own server have neither an answer nor an error; one that only reports does not count. */
export const unanswered = (all: PageRequest[], page: PageStart): number =>
  all.filter((r) => isWeb(r.url) && since(r, page) && !r.status && !r.error && r.resourceType !== "Ping" && new URL(r.url).origin === new URL(page.href).origin).length;

/** Errors of this page in the console; null when an earlier page's may be among them. A blocked advert is no error of the page. */
export function readConsole(logs: { before: number[]; console: ConsoleEntry[]; errors: ConsoleEntry[]; requests: PageRequest[] }, page: PageStart, fresh: boolean): Fault[] | null {
  const isOwn = (text: string) => !(text.match(/https?:\/\/[^\s/"')]+/g) ?? []).some((u) => isAdHost(u.replace(/^https?:\/\//, "")));
  const errors = [...logs.console.slice(fresh ? logs.before[0] : 0).filter((m) => m.type === "error"), ...logs.errors.slice(fresh ? logs.before[1] : 0)];
  const texts = [...new Set(errors.map((e) => (e.text ?? "").trim().split("\n")[0]!).filter((t) => t && isOwn(t)))];
  if (!texts.length) return [];
  const certain = fresh ? Math.max(...logs.before) < LOG_MAX : !logs.requests.some((r) => r.resourceType === "Document" && isWeb(r.url) && !since(r, page));
  return certain ? texts.map((text) => ({ kind: "console" as const, id: text, name: "", text, detail: "", theme: null, size: null })) : null;
}
