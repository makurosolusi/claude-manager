import { ARG_MAX } from "./browser.audit.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { actionSelector, ASK_MAX, checkGate, cursorOf, heldMessage, HELD_EXIT, maskedName, probeTarget, refusedMessage, riskyName, type GateVerdict } from "./browser.gate.ts";
import { claimNarration, narrationLine } from "./browser.narrate.ts";
import { updateSession } from "./browser.registry.ts";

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
  stop?: { code: number; err: string; note: "held" | "owner-no" };
  /** The narration line being spoken, if any; awaited before the command returns. */
  spoken?: Promise<void>;
  /** For plain typing (`typeCheck` given): whether the element is a password field. */
  password?: boolean;
  /** For an action that needed the owner's yes (held, refused, or run after it): the masked name he was asked about; unset when the element has none. */
  asked?: string;
}

/**
 * Probes the element of an action verb, then under the session lock: checks the yes-gate, and when it passes sets the
 * manager cursor and takes the narration slot. Verbs without an element return {} at once. For plain typing, `typeCheck`
 * is given: the probe's own `type` read says whether it is a password field (no extra process); only a failed probe runs it.
 */
export async function beforeAction(id: string, verb: string, args: string[], typeCheck: (() => Promise<boolean>) | null, deps: BrowserDeps): Promise<BeforeAction> {
  const sel = actionSelector(verb, args);
  if (sel === null) return {};
  const info = await probeTarget(deps.run, id, sel);
  const password = typeCheck ? (info ? info.password : await typeCheck()) : false;
  const now = deps.now();
  let verdict = "pass" as GateVerdict; // set inside the lock callback
  let asked = "";
  let speak = false;
  let named = "";
  let rowName: string | undefined;
  updateSession(id, (s) => {
    const risky = riskyName(verb, info, sel, password);
    if (risky !== null) {
      if (info?.name) rowName = maskedName(s, info.name, ARG_MAX);
      asked = maskedName(s, risky, ASK_MAX);
      // A yes is for what the owner saw: the same ref can name another element later, or the same one on another site.
      // The page's own answer first: the stored address is late when a page moves by itself.
      verdict = checkGate(s, JSON.stringify([info?.host ?? s.url.split("/")[0], verb, sel, asked]), verb, asked, now);
    }
    if (verdict !== "pass") return;
    named = maskedName(s, info?.name ?? "");
    if (info) s.cursor = cursorOf(s, verb, info, now);
    speak = claimNarration(s, now, deps.ownerAsked);
  });
  if (verdict === "hold") return { stop: { code: HELD_EXIT, err: heldMessage(verb, asked), note: "held" }, password, asked: rowName };
  if (verdict === "no") return { stop: { code: 1, err: refusedMessage(verb, asked), note: "owner-no" }, password, asked: rowName };
  const say = deps.narrate;
  const line = speak && say ? narrationLine(verb, named) : null;
  return line && say ? { spoken: say(line), password, asked: rowName } : { password, asked: rowName };
}
