import { parseSteps } from "../desktop/desktop.steps.ts";
import type { Step } from "../desktop/desktop.types.ts";
import type { QuickWhy } from "../voice/quick.types.ts";
import { QUICK_VERBS } from "../voice/quick.words.ts";

// What the lines of a quick answer may be, and which refusals leave another way open. Pure.

/** No other way may be tried after these. Every other reason is about one step: the session is told, and the order goes on. */
const ENDS: ReadonlySet<QuickWhy> = new Set([
  "off", "unsupported", "permission", "locked", "busy", "paused", "asking", "stopped", "secure", "never", "denied", "helper", "cancelled",
]);
export const endsOrder = (why: QuickWhy): boolean => ENDS.has(why);

export const NO_PICTURE = "there was no picture";
export const WAS_BEHIND = "it was behind; it is in front now, use this picture";
const NUMBERED = "a number of the list can't be used, only a name or a place in the picture";
const DRAG_FORM = "a drag goes between two places in the picture: drag 300,200 to 400,250";

/** The first line with a place in the picture is `place`; null: none has one. */
export type QuickLines = { ok: true; steps: Step[]; place: string | null } | { ok: false; line: string; because: string };

/** Stands for a look while the lines are read, so that a place without a picture gets a reason of its own. */
const UNSEEN = "unseen";

function wrong(step: Step, seen: boolean): string | null {
  if (step.do !== "act") return null;
  const spots = spotsOf(step);
  if (spots.some((spot) => "ref" in spot)) return NUMBERED;
  if (step.act.verb === "drag" && !spots.every((spot) => "px" in spot)) return DRAG_FORM;
  return seen || !spots.some((spot) => "px" in spot) ? null : NO_PICTURE;
}

function spotsOf(step: Extract<Step, { do: "act" }>): object[] {
  const { act } = step;
  return [...("at" in act && act.at ? [act.at] : []), ...("to" in act && act.to ? [act.to] : [])].filter((spot) => typeof spot === "object");
}

/** `snap`: the look whose picture the lines were written for. */
export function readLines(lines: string[], snap?: string): QuickLines {
  const unknown = lines.find((line) => !QUICK_VERBS.has(line.split(/\s/, 1)[0]!));
  if (unknown !== undefined) return { ok: false, line: unknown, because: "that is no step" };
  const parsed = parseSteps(lines.join("\n"), { snap: snap ?? UNSEEN, readSvg: () => "" });
  if (!parsed.ok) return { ok: false, line: lines[parsed.line - 1]!, because: parsed.error };
  let place: string | null = null;
  for (const step of parsed.steps) {
    const because = wrong(step, snap !== undefined);
    if (because) return { ok: false, line: lines[step.line - 1]!, because };
    if (step.do === "act" && spotsOf(step).some((spot) => "px" in spot)) place ??= lines[step.line - 1]!;
  }
  return { ok: true, steps: parsed.steps, place };
}
