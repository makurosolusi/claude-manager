import { isVague, namesAmount, riskOf } from "../desktop/desktop.words.ts";
import type { PastStep, StepPlace } from "../host/owner.steps.ts";
import { KIND_OF, nearLine, orderCheck, orderQuestion, ownWords, stepPlace, type OrderCheck, type OrderedStep } from "../server/desktop.asked.ts";
import { hostPath } from "./browser.audit.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { ASK_MAX, maskedName, type TargetInfo } from "./browser.gate.ts";
import { evalProbe } from "./browser.page.ts";
import type { StoredSession } from "./browser.registry.ts";

// T-2812: did the owner order this click himself? Loaded only when a click is about to be held (browser.act.ts).
// The witness hears the page's own words for the step and his messages, never anything the agent said.

const TITLE_MAX = 200;
/** A page with more visible text than this counts as one that cannot be read. */
const TEXT_MAX = 200_000;
/** More than is told of what stands beside the element, so that a secret is masked before the text is cut. */
const NEAR_TEXT_MAX = 2_000;

/**
 * A function of the element's box (null: not known) that gives the page's address, title and visible text, also of open shadow
 * roots and frames; `blind`: a visible frame's text cannot be read. `near`: the text of the nearest row, list item, article,
 * dialog or form around the element, without its own; "" when there is none.
 */
export const PAGE_JS = `((target) => {
  const REGION = "tr,[role=row],li,[role=listitem],article,[role=article],dialog,[role=dialog],[role=alertdialog],form";
  const texts = [document.body ? document.body.innerText : ""];
  let blind = !document.body, found = null;
  const same = (a, b) => Math.abs(a - b) <= 1;
  const walk = (root, dx, dy) => {
    for (const el of root.querySelectorAll("*")) {
      if (target) {
        const r = el.getBoundingClientRect();
        if (same(r.x + dx, target.x) && same(r.y + dy, target.y) && same(r.width, target.w) && same(r.height, target.h)) found = el;
      }
      if (el.shadowRoot) {
        for (const c of el.shadowRoot.children) if (!/^(?:STYLE|SCRIPT|TEMPLATE|LINK)$/.test(c.tagName)) texts.push(c.innerText || "");
        walk(el.shadowRoot, dx, dy);
      }
      if (!/^I?FRAME$/.test(el.tagName)) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      let doc = null;
      try { doc = el.contentDocument; } catch { /* another site's frame */ }
      if (doc && doc.body) { texts.push(doc.body.innerText); walk(doc, dx + box.x + (el.clientLeft || 0), dy + box.y + (el.clientTop || 0)); } else blind = true;
    }
  };
  walk(document, 0, 0);
  const plain = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const above = (el) => el.parentElement || (el.getRootNode().host || null);
  let near = "";
  const own = found ? plain(found.innerText) : "";
  for (let el = found && above(found); el && !near; el = above(el)) {
    if (!el.matches(REGION)) continue;
    const all = plain(el.innerText), at = own ? all.lastIndexOf(own) : -1;
    near = plain(at < 0 ? all : all.slice(0, at) + " " + all.slice(at + own.length));
  }
  return JSON.stringify({ url: location.href, title: document.title, text: texts.join("\\n").slice(0, ${TEXT_MAX + 1}), blind, near: near.slice(0, ${NEAR_TEXT_MAX}) });
})`;

interface Page { url: string; title: string; text: string; blind: boolean; near: string }

async function readPage(id: string, box: TargetInfo["box"], deps: BrowserDeps): Promise<Page | null> {
  const got = await evalProbe(id, `${PAGE_JS}(${JSON.stringify(box)})`, deps);
  if (typeof got !== "string") return null;
  let page: Partial<Page> | null;
  try {
    page = JSON.parse(got) as Partial<Page> | null;
  } catch {
    return null; // not our script's answer: the page cannot be read
  }
  return page && [page.url, page.title, page.text, page.near].every((v) => typeof v === "string") && typeof page.blind === "boolean" ? (page as Page) : null;
}

const pays = (texts: string[]): boolean => riskOf(texts, ["pay"]) !== null;

/** An address or a selector as words: "/check_out?next=pay+now" holds "check out" and "pay now". */
function asWords(s: string): string {
  let plain = s;
  try {
    plain = decodeURIComponent(s);
  } catch {
    // a lone "%": read as it stands
  }
  return plain.replace(/[_+]/g, " ");
}

/** False for a name such as "Confirm", "Send" or "Next", which may stand under a payment: then the page's text decides too. */
function saysItself(name: string): boolean {
  const risk = riskOf([name]);
  return !isVague(name) && riskOf([name], ["send"]) === null && (risk === "delete" || risk === "publish" || risk === "login");
}

/** url: the full address. step: what the witness is told; null when only the owner's yes will do. past: the same click as it is kept. */
export interface Look { url: string; step: OrderedStep | null; past: StepPlace }

/** This click as the page shows it now; null: a password field, or an element, a name or a page that cannot be read. */
export async function lookAt(s: StoredSession, verb: string, args: string[], info: TargetInfo | null, deps: BrowserDeps): Promise<Look | null> {
  // Without a name of the page's own, the name would be the selector: the agent's words.
  if (!info?.name || !info.host || info.password || verb === "fill" || verb === "type") return null;
  const name = maskedName(s, info.name, Infinity);
  if (name.length > ASK_MAX) return null;
  const words = args.filter((a) => !a.startsWith("-"));
  const value = verb === "select" ? maskedName(s, words.slice(1).join(", "), Infinity) : "";
  if (value.length > ASK_MAX) return null;
  const page = await readPage(s.id, info.box, deps);
  if (!page || hostPath(page.url).split("/")[0] !== info.host) return null;
  const does = verb === "select" ? `choosing "${value}" in "${name}"` : verb === "check" ? `ticking "${name}"` : verb === "uncheck" ? `unticking "${name}"` : `pressing "${name}"`;
  const at = { app: "Browser", window: `${maskedName(s, page.title, TITLE_MAX)} ${info.host}`.trim(), does };
  const look = { url: page.url, past: stepPlace(at) };
  // Paying always asks him.
  if (pays([info.name, page.title, ...[page.url, ...words].map(asWords)])) return { ...look, step: null };
  if (!saysItself(info.name) && (page.blind || page.text.length > TEXT_MAX || pays([page.text]) || namesAmount(page.text))) return { ...look, step: null };
  const risk = riskOf([info.name]), kind = risk ? KIND_OF[risk] : undefined, near = nearLine(maskedName(s, page.near, Infinity));
  return { ...look, step: { ...at, ...(near ? { near } : {}), ...(kind ? { kind } : {}) } };
}

export interface HisSide {
  /** The chat session that runs the command; null when there is none. */
  id: string | null;
  now: number;
  check?: OrderCheck;
}

/** Only with his choice "risky things only" on the Hands-free page are his words read and steps kept. */
async function onlyRisky(): Promise<boolean> {
  const { loadConfigSync } = await import("../config/config.store.ts");
  return (loadConfigSync().desktop?.ask ?? "risky") === "risky";
}

async function hisWords({ id, now }: HisSide): Promise<{ text: string; at: number }[]> {
  if (!id || !(await onlyRisky())) return [];
  const { standingWords } = await import("../host/owner.orders.ts");
  return standingWords(id, now);
}

/** When his newest message that counts came; null: there is none. */
export const newestWord = async (his: HisSide): Promise<number | null> => (await hisWords(his)).findLast((s) => ownWords(s.text))?.at ?? null;

/** True only when the witness says he ordered the step. Its process is gone when this returns. Throws when what already happened cannot be read. */
export async function heOrdered(step: OrderedStep, his: HisSide): Promise<boolean> {
  const said = await hisWords(his);
  if (!said.length) return false;
  const { pastSteps } = await import("../host/owner.steps.ts");
  const question = orderQuestion(said, pastSteps(his.id!, his.now), step, his.now);
  if (!question) return false;
  // Its log lines would stand in the agent's output; that it ran and how it ended is in the work log anyway.
  const check = his.check ?? orderCheck(() => {});
  try {
    return (await check.ask(question)) === "asked";
  } finally {
    await check.rest();
  }
}

/** Keeps a click that runs on his word, or his No to one, for the next question. Throws when it cannot be written. */
export async function keepStep(id: string, step: StepPlace & Pick<PastStep, "how">, now: number): Promise<void> {
  if (!(await onlyRisky())) return;
  const { notePastStep } = await import("../host/owner.steps.ts");
  notePastStep(id, step, now);
}
