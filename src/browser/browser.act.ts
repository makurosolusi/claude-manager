import type { Caller } from "../control/control.caller.ts";
import { ARG_MAX, auditBrowser } from "./browser.audit.ts";
import { pausedMessage, PAUSED_EXIT } from "./browser.control.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { actionSelector, ASK_MAX, checkGate, cursorOf, heldMessage, HELD_EXIT, maskedName, probeTarget, refusedMessage, riskyName, type GateVerdict, type TargetInfo } from "./browser.gate.ts";
import { claimNarration, narrationLine } from "./browser.narrate.ts";
import type { Look } from "./browser.ordered.ts";
import { readSession, updateSession } from "./browser.registry.ts";
import type { BrowserGate } from "./browser.types.ts";

// T-857: what execVerb does before an agent's action on an element (cursor, yes-gate, narration) and the one note that
// tells the agent what the owner pointed at in the live view.

/** A pointing older than this is not told any more. */
export const POINT_TTL_MS = 5 * 60_000;

/** Takes what the owner pointed at, so exactly one command prints it; null when nothing fresh is pending. */
export function claimPointed(id: string, now: number): string | null {
  let text: string | null = null;
  updateSession(id, (s) => {
    if (!s.pointed) return;
    if (now - s.pointed.at <= POINT_TTL_MS) text = s.pointed.text;
    s.pointed = null;
  });
  return text === null ? null : `Owner points at: ${text}.`;
}

export interface BeforeAction {
  /** Set when the action must not run now: the exit code and message for the agent. */
  stop?: { code: number; err: string; note: "held" | "owner-no" | "paused" };
  /** The narration line being spoken, if any; awaited before the command returns. */
  spoken?: Promise<void>;
  /** For plain typing (`typeCheck` given): whether the element is a password field. */
  password?: boolean;
  /** For an action that needed the owner's yes (held, refused, or run after it): the masked name he was asked about; unset when the element has none. */
  asked?: string;
}

/** One pass through the gate. `question`: its key and, when it was open already, since when it has been judged; unset when the action needs no yes. */
interface Passed {
  verdict: GateVerdict | "paused";
  asked: string;
  rowName?: string;
  named: string;
  speak: boolean;
  question?: { key: string; openSince: number | null; refused: boolean };
  /** The held click as its chat's later questions are told of it. */
  about?: BrowserGate["about"];
}

/** `orderedKey`: the question the witness answered with "he ordered it". `judged`: when the witness began; unset on the first pass, which asks him nothing yet when `quiet`. */
interface PassOpts { quiet?: boolean; judged?: number; orderedKey?: string; about?: BrowserGate["about"] }

/** Under the session lock: the yes-gate, and when it passes the manager cursor and the narration slot. Null when the session is gone. */
function passGate(id: string, verb: string, sel: string, info: TargetInfo | null, password: boolean, deps: BrowserDeps, { quiet, judged, orderedKey, about }: PassOpts): (Passed & { byOrder: boolean }) | null {
  const now = deps.now();
  const p: Passed & { byOrder: boolean } = { verdict: "pass", asked: "", named: "", speak: false, byOrder: false };
  const rec = updateSession(id, (s) => {
    const risky = riskyName(verb, info, sel, password);
    if (risky !== null) {
      if (info?.name) p.rowName = maskedName(s, info.name, ARG_MAX);
      p.asked = maskedName(s, risky, ASK_MAX);
      // A yes is for what the owner saw: the same ref can name another element later, or the same one on another site.
      // The page's own answer first: the stored address is late when a page moves by itself.
      const key = JSON.stringify([info?.host ?? s.url.split("/")[0], verb, sel, p.asked]);
      const before = s.gate;
      const open = before?.key === key && before.answer === null ? before : null;
      p.question = { key, openSince: open ? (open.judgedAt ?? open.at) : null, refused: !!s.refused?.includes(p.asked) };
      p.about = about ?? (before?.key === key ? before.about : undefined);
      p.verdict = checkGate(s, key, verb, p.asked, now);
      if (p.verdict === "hold" && orderedKey === key) {
        p.verdict = "pass";
        p.byOrder = true;
        s.gate = open ? null : before;
      } else if (p.verdict === "hold" && quiet) s.gate = before;
      else if (p.verdict === "hold") {
        if (judged !== undefined) s.gate!.judgedAt = judged;
        if (p.about) s.gate!.about = p.about;
      }
    }
    // He may have taken over while the witness thought.
    if (judged !== undefined && p.verdict === "pass" && s.control === "owner") p.verdict = "paused";
    if (p.verdict !== "pass") return;
    p.named = maskedName(s, info?.name ?? "");
    if (info) s.cursor = cursorOf(s, verb, info, now);
    p.speak = claimNarration(s, now, deps.ownerAsked);
  });
  return rec && p;
}

/** Whether the witness may judge a held action: one he said no to never, one that waits already only after a newer message of his. */
async function mayJudge({ openSince, refused }: NonNullable<Passed["question"]>, deps: BrowserDeps): Promise<boolean> {
  if (refused) return false;
  if (!deps.lastSaid) return openSince === null;
  const said = await deps.lastSaid();
  return said !== null && (openSince === null || said > openSince);
}

/** An agent's action that is about to be held. chat: the session that runs it. */
interface Held { id: string; verb: string; sel: string; args: string[]; info: TargetInfo | null; chat: string }

async function lookOf({ id, verb, args }: Held, target: TargetInfo | null, deps: BrowserDeps): Promise<Look | null> {
  const { lookAt } = await import("./browser.ordered.ts");
  const s = readSession(id);
  return s && lookAt(s, verb, args, target, deps);
}

const aboutOf = ({ chat }: Held, look: Look | null) => look ? { chat, ...look.past } : undefined;

/**
 * The second pass of a held action, after the witness was asked whether he ordered it himself (docs/plans/asked-for-it-t2812.md).
 * No lock is held while it thinks, so its yes counts only when the element and the page, looked at again, still say the very same.
 */
async function judge(held: Held, key: string, ordered: NonNullable<BrowserDeps["ordered"]>, deps: BrowserDeps) {
  const { id, verb, sel, info } = held, judged = deps.now();
  let target = info, look: Look | null = null;
  let orderedKey: string | undefined;
  try {
    const first = (look = await lookOf(held, info, deps));
    if (first?.step && (await ordered(first.step))) {
      const again = await probeTarget(deps.run, id, sel);
      if (again && riskyName(verb, again, sel) !== null) {
        target = again;
        look = await lookOf(held, again, deps);
        if (JSON.stringify(look) === JSON.stringify(first)) orderedKey = key;
      }
    }
  } catch {
    // Held like any other: the owner is asked, and the agent hears nothing of it.
  }
  return passGate(id, verb, sel, target, false, deps, { judged, orderedKey, about: aboutOf(held, look) });
}

/** Held without the witness. A new question reads the page, so that his answer can be kept with what it was about. */
async function holdUnjudged(held: Held, isNew: boolean, deps: BrowserDeps) {
  const look = isNew ? await lookOf(held, held.info, deps).catch(() => null) : null; // without it only the note is missing
  return passGate(held.id, held.verb, held.sel, held.info, false, deps, { about: aboutOf(held, look) });
}

/** Keeps that a held action runs now. Without that note his order would count again, so then he is asked; after his own yes it runs all the same. */
async function keepRun(held: Held, p: Passed & { byOrder: boolean }, deps: BrowserDeps) {
  if (!p.about || !deps.keep) return p;
  const { chat, does, place } = p.about;
  try {
    await deps.keep(chat, { how: "done", does, place });
    return p;
  } catch (err) {
    console.error(`browser: keep what ${chat} did in ${held.id}: ${err instanceof Error ? err.message : String(err)}`);
    return p.byOrder ? passGate(held.id, held.verb, held.sel, held.info, false, deps, { about: p.about }) : p;
  }
}

/**
 * Probes the element of an action verb, then under the session lock: checks the yes-gate, and when it passes sets the
 * manager cursor and takes the narration slot. Verbs without an element return {} at once. For plain typing, `typeCheck`
 * is given: the probe's own `type` read says whether it is a password field (no extra process); only a failed probe runs it.
 * A click that would be held runs when the owner ordered it in his own messages to the agent's chat (`deps.ordered`).
 */
export async function beforeAction(id: string, verb: string, args: string[], typeCheck: (() => Promise<boolean>) | null, deps: BrowserDeps, caller: Caller): Promise<BeforeAction> {
  const sel = actionSelector(verb, args);
  if (sel === null) return {};
  const info = await probeTarget(deps.run, id, sel);
  const password = typeCheck ? (info ? info.password : await typeCheck()) : false;
  const ordered = caller.agent && caller.id && !password ? deps.ordered : undefined;
  const held: Held | null = ordered && caller.id ? { id, verb, sel, args, info, chat: caller.id } : null;
  let p = passGate(id, verb, sel, info, password, deps, { quiet: !!ordered });
  if (ordered && held && p?.verdict === "hold" && p.question) {
    const { key, openSince } = p.question;
    const allowed = await mayJudge(p.question, deps).catch(() => false); // his messages cannot be read: held as without them
    p = (allowed ? await judge(held, key, ordered, deps) : await holdUnjudged(held, openSince === null, deps)) ?? p;
  }
  if (held && p?.question && p.verdict === "pass") p = (await keepRun(held, p, deps)) ?? p;
  if (!p) return { password };
  const { verdict, asked, rowName } = p;
  if (verdict === "hold") return { stop: { code: HELD_EXIT, err: heldMessage(verb, asked), note: "held" }, password, asked: rowName };
  if (verdict === "no") return { stop: { code: 1, err: refusedMessage(verb, asked), note: "owner-no" }, password, asked: rowName };
  if (verdict === "paused") return { stop: { code: PAUSED_EXIT, err: pausedMessage(id), note: "paused" }, password, asked: rowName };
  if (p.byOrder) auditOrder(id, verb, caller);
  const say = deps.narrate;
  const line = p.speak && say ? narrationLine(verb, p.named) : null;
  return line && say ? { spoken: say(line), password, asked: rowName } : { password, asked: rowName };
}

/** The line his yes in the live view would have left (src/server/browser.gate.ts). */
function auditOrder(id: string, verb: string, caller: Caller): void {
  const s = readSession(id);
  if (s) auditBrowser({ verb: "gate", decision: "allow", session: id, profile: s.profile, agent: s.owner.agent, target: s.url, callerId: caller.id, by: caller.id, note: `ordered:${verb}` });
}
