import { PERSONAS } from "../../roles/roles.persona.ts";
import { BOT_COLORS, BOT_IDS, botRef } from "../bots/bots.catalog.ts";

// Which nickname and face each division's manager gets. Default's manager is always Max (not here).
//
// Scheme: every division has a preferred slot (a hash of its id). Divisions claim slots in creation order (the order the
// config lists them, which is the order /api/divisions returns); a division whose slot is taken moves to the next free
// one. So adding a division never changes an existing one (it is last in line), and removing one can only move a later
// division that had been pushed past it. Chosen over persisting the name in the config: that needs a config write and a
// migration for every existing division, while this needs none and gives the same result as long as divisions are only added.

/** Friendly manager nicknames; none is a preset agent's nickname, so a manager never shares a name with its team. */
export const MANAGER_NAMES = [
  "Nova", "Atlas", "Juno", "Orion", "Sage", "Iris", "Felix", "Luna", "Milo", "Ivy", "Hugo", "Nora",
  "Leo", "Maya", "Theo", "Zara", "Ezra", "Cleo", "Otto", "Piper", "Jasper", "Hazel", "Rowan", "Quinn",
] as const;
/** Faces: the 20 non-preset bots, so a manager never wears a preset agent's face. */
const FACES = BOT_IDS.slice(BOT_IDS.indexOf("sprout"));
const TAKEN_NAMES = new Set(Object.values(PERSONAS).map((p) => p.nickname));
const SLOTS = MANAGER_NAMES.length;

/** FNV-1a: a small stable hash, the same in every browser and on every call. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Nickname and face of one slot. Slots past the list ("Nova 2") only happen with more divisions than names. */
export function slotPersona(slot: number): { nickname: string; icon: string } {
  const name = MANAGER_NAMES[slot % SLOTS]!;
  const round = Math.floor(slot / SLOTS);
  return { nickname: round ? `${name} ${round + 1}` : name, icon: botRef(FACES[slot % FACES.length]!, BOT_COLORS[slot % BOT_COLORS.length]!) };
}

/** Slot per division id, claimed in the given (creation) order: the preferred slot, else the next free one; past the list, the next unused overflow slot. */
export function assignSlots(ids: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<number>();
  for (const id of ids) {
    if (out.has(id)) continue;
    const first = hash(id) % SLOTS;
    let slot = -1;
    for (let k = 0; k < SLOTS && slot < 0; k++) if (!used.has((first + k) % SLOTS)) slot = (first + k) % SLOTS;
    for (let k = SLOTS; slot < 0; k++) if (!used.has(k)) slot = k;
    used.add(slot);
    out.set(id, slot);
  }
  return out;
}

let slots = new Map<string, number>();
let order = "";

/** Tells the page which divisions exist, in creation order (the app does this when /api/divisions loads). Idempotent. */
export function setDivisionOrder(ids: readonly string[]): void {
  const key = ids.join("\n");
  if (key === order) return;
  order = key;
  slots = assignSlots(ids);
}

/** The slot of a division: its assigned one, or its preferred one before the list is known. */
export const divisionSlot = (id: string): number => slots.get(id) ?? hash(id) % SLOTS;

/** True when no list name is a preset agent's nickname (guards edits to MANAGER_NAMES). */
export const namesAreFree = (): boolean => MANAGER_NAMES.every((n) => !TAKEN_NAMES.has(n));
