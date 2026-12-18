import { ALL_ANIMALS, ANIMALS, ANIMALS_EN, pickAnimal, uniqueCall } from "./manager.animals.ts";
import { ID_TO_EN } from "./manager.animals.en.ts";
import type { ManagerRecord } from "./manager.record.ts";

// One-time move of the auto-assigned Indonesian call names to English (the default since the name style setting).
// The old name stays in `aliases` so addresses people already use keep working; names the owner chose are never touched.

const SUFFIX_RE = /-\d+$/;
const ID_ONLY = new Set(ANIMALS.map((a) => a.id).filter((id) => !ANIMALS_EN.some((e) => e.id === id)));

/**
 * Renames records whose call name came from the Indonesian pool (no `callNameSource` yet) to the English equivalent, or
 * the next free English name, keeping the old name in `aliases`. A legacy name outside the pool was the owner's: it is marked so.
 * Idempotent (every visited record gets a `callNameSource`); returns how many records changed.
 */
export function migrateCallNamesToEnglish(managers: ManagerRecord[]): number {
  let changed = 0;
  const calls = new Set(managers.map((m) => m.callName).filter((c): c is string => !!c));
  for (const m of [...managers].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))) {
    if (!m.callName || m.callNameSource) continue;
    const base = m.callName.replace(SUFFIX_RE, "");
    if (!ID_ONLY.has(base) && !ALL_ANIMALS.some((a) => a.id === base)) {
      m.callNameSource = "owner";
      changed++;
      continue;
    }
    m.callNameSource = "auto";
    changed++;
    if (!ID_ONLY.has(base)) continue; // a name both pools share is already English
    const old = m.callName;
    calls.delete(old);
    const direct = ID_TO_EN[base];
    const english = direct && !calls.has(direct) ? direct : pickAnimal(m.id, calls, ANIMALS_EN).id;
    m.callName = uniqueCall(english, calls);
    m.animal = english;
    m.aliases = [...new Set([...(m.aliases ?? []), old])];
    calls.add(m.callName);
  }
  return changed;
}
