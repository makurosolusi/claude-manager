// What is wrong with a project's notes: changed refs, contradictions, pinned notes that overrun the budget. Feeds doctor and the dashboard.
import { contradictions } from "./brain.contradict.ts";
import { BRAIN_BUDGET, type GlobalBrain } from "./brain.memory.types.ts";
import { staleIds } from "./brain.refs.ts";
import { BRAIN_SECTIONS, type BrainView } from "./brain.types.ts";

/** More stale notes than this is a warning. */
export const STALE_WARN_OVER = 10;
/** One injected bullet is "- " + text + newline. */
const pinnedChars = (items: readonly { text: string; pinned?: boolean }[]) => items.filter((i) => i.pinned).reduce((n, i) => n + i.text.length + 3, 0);

export interface Health {
  stale: string[];
  contradictions: [string, string][];
  pinned: number;
}

/** Stale ids (when the brain knows its project dir), contradicting pairs and the chars pinned notes take. */
export function healthOf(view: BrainView): Health {
  const notes = BRAIN_SECTIONS.flatMap((s) => view.sections[s].map((i) => ({ ...i, section: s })));
  return {
    stale: view.cwd ? [...staleIds(view.cwd, view.key, notes)] : [],
    contradictions: contradictions(notes),
    pinned: pinnedChars(notes),
  };
}

/** Doctor lines for one project; empty when the notes are healthy. */
export function brainWarnings(view: BrainView): string[] {
  const h = healthOf(view);
  const name = `Brain for ${view.cwd ?? view.key}`;
  const out: string[] = [];
  if (h.pinned > BRAIN_BUDGET.project) out.push(`${name}: pinned notes take ${h.pinned} of ${BRAIN_BUDGET.project} chars; unpin or shorten some.`);
  if (h.stale.length > STALE_WARN_OVER) out.push(`${name}: ${h.stale.length} notes rest on files that changed (${h.stale.slice(0, 5).join(", ")}…); check them; housekeeping archives notes stale for 14 days.`);
  if (h.contradictions.length) out.push(`${name}: ${h.contradictions.map(([a, b]) => `${a} vs ${b}`).slice(0, 5).join(", ")} may contradict each other; keep one.`);
  return out;
}

/** A doctor line when pinned global notes take more than the global budget; null when they fit. */
export function globalPinnedWarning(g: GlobalBrain): string | null {
  const n = pinnedChars(g.items);
  return n > BRAIN_BUDGET.global ? `Global brain: pinned notes take ${n} of ${BRAIN_BUDGET.global} chars; unpin or shorten some.` : null;
}
