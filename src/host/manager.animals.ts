import { CliError } from "../cli.error.ts";
import type { NameStyle } from "../config/config.namestyle.ts";
import { RAW_EN } from "./manager.animals.en.ts";
import type { ManagerRecord } from "./manager.record.ts";

// A manager's call name: an English animal ("goat"; Indonesian "kambing" with nameStyle "id"), unique on this device, with an emoji and a colour for its avatar.
// The name addresses it as <call>@<project> (the label stays the permanent identity); the owner may rename it.

export interface Animal { id: string; emoji: string; hue: number }

const CALL_NAME_MAX = 24;
/** Call names: a lowercase letter, then 1-23 of a-z, 0-9 or "-". */
export const CALL_NAME_RE = new RegExp(`^[a-z][a-z0-9-]{1,${CALL_NAME_MAX - 1}}$`);
/** Hue step that spreads neighbours in the pool around the colour wheel (the golden angle). */
const HUE_STEP = 137;
const HUE_MAX = 360;

const RAW = `kambing 🐐|kucing 🐈|anjing 🐕|sapi 🐄|kerbau 🐃|kuda 🐎|domba 🐑|babi 🐖|gajah 🐘|harimau 🐅|singa 🦁|macan 🐆|badak 🦏|jerapah 🦒|zebra 🦓|monyet 🐒|orangutan 🦧|gorila 🦍|beruang 🐻|panda 🐼
|rusa 🦌|banteng 🐂|unta 🐪|kanguru 🦘|koala 🐨|landak 🦔|bajing 🐿️|rubah 🦊|serigala 🐺|kelelawar 🦇|musang 🦨|kelinci 🐇|tikus 🐁|marmut 🐹|dugong 🐬|paus 🐋|hiu 🦈|gurita 🐙|cumi 🦑|udang 🦐
|kepiting 🦀|lobster 🦞|ikan 🐟|badut 🐠|buntal 🐡|penyu 🐢|buaya 🐊|bunglon 🦎|kadal 🦎|ular 🐍|komodo 🦎|katak 🐸|kodok 🐸|ayam 🐓|bebek 🦆|angsa 🦢|merpati 🕊️|elang 🦅|pungguk 🦉|flamingo 🦩
|kakatua 🦜|nuri 🦜|beo 🦜|merak 🦚|kalkun 🦃|pinguin 🐧|camar 🐦|pipit 🐦|gagak 🐦|kutilang 🐦|jalak 🐦|murai 🐦|cendrawasih 🐦|rajawali 🦅|garuda 🦅|kasuari 🐦|maleo 🐣|kupu 🦋|lebah 🐝|semut 🐜
|kumbang 🪲|kecoa 🪳|nyamuk 🦟|lalat 🪰|jangkrik 🦗|belalang 🦗|capung 🦗|laba 🕷️|kalajengking 🦂|siput 🐌|cacing 🪱|ulat 🐛|kunang 🪲|tapir 🦫|trenggiling 🦔|bekantan 🐒|owa 🐒|lutung 🐒|babirusa 🐗|celeng 🐗`;

const parsePool = (raw: string): readonly Animal[] => raw.split("|").map((s, i) => {
  const [id, emoji] = s.trim().split(" ");
  return { id: id!, emoji: emoji!, hue: (i * HUE_STEP) % HUE_MAX };
});

/** The Indonesian pool, in a fixed order: every entry has an id (the call name it starts as), an emoji and a hue. */
export const ANIMALS: readonly Animal[] = parsePool(RAW);
/** The English pool (the default). */
export const ANIMALS_EN: readonly Animal[] = parsePool(RAW_EN);
/** Both pools, to look an avatar up by animal id (a record may carry either). English first: it wins an id both pools share. */
export const ALL_ANIMALS: readonly Animal[] = [...ANIMALS_EN, ...ANIMALS];
/** The pool new call names come from. */
export const poolFor = (style: NameStyle): readonly Animal[] => (style === "id" ? ANIMALS : ANIMALS_EN);

/** A stable 32-bit hash of `s` (FNV-1a), so the same manager id always starts at the same animal. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** The first animal from a seed-chosen start whose id is not in `taken`; the seed's own animal when the whole pool is taken (the call name then gets a suffix). */
export function pickAnimal(seed: string, taken: ReadonlySet<string> = new Set(), pool: readonly Animal[] = ANIMALS_EN): Animal {
  const start = hash(seed) % pool.length;
  for (let k = 0; k < pool.length; k++) {
    const a = pool[(start + k) % pool.length]!;
    if (!taken.has(a.id)) return a;
  }
  return pool[start]!;
}

/** `raw` as a call name (lowercased, other characters turned into "-"), or null when it cannot be one. */
export function slugCall(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return CALL_NAME_RE.test(s) ? s : null;
}

/** `base`, else "base-2", "base-3"... until no call name in `taken` has it. */
export function uniqueCall(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

const callsOf = (managers: readonly Pick<ManagerRecord, "callName">[]): Set<string> => new Set(managers.map((m) => m.callName).filter((c): c is string => !!c));

/** Gives `rec` an animal of the `style` pool and a device-unique call name among `managers` (a record already in the list is ignored by id); the name is auto-assigned. */
export function assignCallName(rec: Pick<ManagerRecord, "id" | "callName" | "animal" | "callNameSource">, managers: readonly ManagerRecord[], style: NameStyle = "en"): void {
  const others = managers.filter((m) => m.id !== rec.id);
  const taken = callsOf(others);
  const animal = pickAnimal(rec.id, taken, poolFor(style));
  rec.animal = animal.id;
  rec.callName = uniqueCall(animal.id, taken);
  rec.callNameSource = "auto";
}

/** Gives every record without a call name one, oldest first so the same records always get the same animals. Idempotent; returns how many it set. */
export function backfillCallNames(managers: ManagerRecord[], style: NameStyle = "en"): number {
  let n = 0;
  for (const m of [...managers].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))) {
    if (m.callName && m.animal) continue;
    if (m.callName) m.animal = ALL_ANIMALS.find((a) => a.id === m.callName!.replace(/-\d+$/, ""))?.id ?? pickAnimal(m.id).id;
    else assignCallName(m, managers, style);
    n++;
  }
  return n;
}

/** The call name of the chat that had `name` before: "<name>-old", "-old-2", ..., cut so it stays a valid call name. */
function earlierCall(name: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const tail = n === 1 ? "-old" : `-old-${n}`;
    const call = `${name.slice(0, CALL_NAME_MAX - tail.length).replace(/-+$/, "")}${tail}`;
    if (!taken.has(call)) return call;
  }
}

/**
 * The owner's rename: `name` (validated, device-unique, else 409) or null for a new animal. With `donor` (the record a
 * fresh session replaces) `rec` takes the donor's name and animal, and the donor keeps the face under "<name>-old".
 */
export function setCallName(rec: ManagerRecord, managers: readonly ManagerRecord[], name: string | null, donor?: ManagerRecord, style: NameStyle = "en"): void {
  if (name === null) return assignCallName(rec, managers, style);
  const call = name.trim().toLowerCase();
  if (!CALL_NAME_RE.test(call)) throw new CliError("callName: use 2-24 characters: lowercase letters, digits and \"-\", starting with a letter");
  if (managers.some((m) => m.id !== rec.id && m.id !== donor?.id && m.callName === call)) throw new CliError(`callName: "${call}" is taken by another manager on this device`, 1, "conflict");
  rec.callName = call;
  rec.callNameSource = donor?.callNameSource ?? "owner";
  rec.animal = donor?.animal ?? rec.animal ?? pickAnimal(rec.id).id;
  if (donor) {
    donor.callName = earlierCall(call, callsOf(managers.filter((m) => m.id !== donor.id)));
    donor.animal = rec.animal;
    donor.callNameSource = "auto";
  }
}
