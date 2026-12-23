import type { ManagerRecord } from "../../host/host.types.ts";
import type { Tier } from "./model.tier.ts";
import { words } from "../../lang/lang.ts";

// Jargon the owner should never have to decode (`think · opus`, `inherit`, host status `waiting`), in plain words. UI only.

const SAY = words(
  {
    tier: { think: "Strongest model", work: "Everyday model", basic: "Fast model" } as Record<Tier, string>,
    status: { starting: "Starting", working: "Working", needs_you: "Needs you", waiting: "Idle", stuck: "Stuck", suspended: "Sleeping", exited: "Ended" } as Record<ManagerRecord["status"], string>,
    always: (model: string) => `Always ${model}`, session: "Same model as the session",
  },
  {
    tier: { think: "Model terkuat", work: "Model harian", basic: "Model cepat" },
    status: { starting: "Memulai", working: "Bekerja", needs_you: "Menunggu Anda", waiting: "Diam", stuck: "Macet", suspended: "Tidur", exited: "Berakhir" },
    always: (model) => `Selalu ${model}`, session: "Model yang sama dengan sesi",
  },
);

/** A record whose values are read when used, so a caller that keeps the record still follows the language. */
const live = <T extends Record<string, string>>(pick: () => T): Readonly<T> =>
  Object.defineProperties({}, Object.fromEntries(Object.keys(pick()).map((k) => [k, { enumerable: true, get: () => pick()[k] }]))) as T;

/** Each model tier as people say it. */
export const TIER_WORDS: Readonly<Record<Tier, string>> = live(() => SAY().tier);

/** An agent's model in words: a pinned model by name, a tier by what it means, nothing set = the session's model. */
export function modelWords(m: { tier?: string | null; model?: string | null }): string {
  const model = m.model && m.model !== "inherit" ? m.model : null;
  if (model) return SAY().always(model);
  return m.tier && Object.hasOwn(TIER_WORDS, m.tier) ? TIER_WORDS[m.tier as Tier] : SAY().session;
}

/** A raw host status as the word the Managers page uses for it (prefer `managerStatus` when the whole record is at hand). */
export const HOST_STATUS_WORDS: Readonly<Record<ManagerRecord["status"], string>> = live(() => SAY().status);
