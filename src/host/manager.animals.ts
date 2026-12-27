import { CliError } from "../cli.error.ts";
import type { NameStyle } from "../config/config.namestyle.ts";
import { RAW_EN } from "./manager.animals.en.ts";
import { NO_AVOID, type NameAvoid } from "./manager.name.rules.ts";
import { hashId, PEOPLE, personOf, pickPerson } from "./manager.people.ts";
import type { ManagerRecord } from "./manager.record.ts";

// A manager's call name: a person's name ("lena"; an animal with nameStyle "en" or "id"), unique on this device. An animal has an emoji and a colour for its avatar.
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

/** The first animal from a seed-chosen start whose id is not in `taken`; the seed's own animal when the whole pool is taken (the call name then gets a suffix). */
export function pickAnimal(seed: string, taken: ReadonlySet<string> = new Set(), pool: readonly Animal[] = ANIMALS_EN): Animal {
  const start = hashId(seed) % pool.length;
  for (let k = 0; k < pool.length; k++) {
    const a = pool[(start + k) % pool.length]!;
    if (!taken.has(a.id)) return a;
  }
  return pool[start]!;
}

/** The face `name` itself stands for (a person or an animal), or undefined. */
const faceOf = (name: string): string | undefined => (PEOPLE.includes(name) ? name : ALL_ANIMALS.find((a) => a.id === name)?.id);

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

/** Every name that already reaches one of `managers`: its call name and the names it had before. */
export const namesInUse = (managers: readonly Pick<ManagerRecord, "callName" | "aliases">[]): Set<string> => new Set([...callsOf(managers), ...managers.flatMap((m) => m.aliases ?? [])]);

/**
 * Gives `rec` a person's name (style "people") or an animal of the `style` pool, and a device-unique call name among `managers`
 * (a record already in the list is ignored by id); the name is auto-assigned. `animal` holds the id of the face either way.
 * `avoid`: names it must or should not be (manager.name.avoid.ts).
 */
export function assignCallName(rec: Pick<ManagerRecord, "id" | "callName" | "animal" | "callNameSource">, managers: readonly ManagerRecord[], style: NameStyle = "en", avoid: NameAvoid = NO_AVOID): void {
  const others = managers.filter((m) => m.id !== rec.id);
  const taken = style === "people" ? namesInUse(others) : callsOf(others);
  const base = style === "people" ? pickPerson(rec.id, taken, avoid) : pickAnimal(rec.id, new Set([...taken, ...avoid.never]), poolFor(style)).id;
  rec.animal = base;
  rec.callName = uniqueCall(base, taken);
  rec.callNameSource = "auto";
}

/** Gives every record without a call name one, oldest first so the same records always get the same names. Idempotent; returns how many it set. */
export function backfillCallNames(managers: ManagerRecord[], style: NameStyle = "en"): number {
  let n = 0;
  for (const m of [...managers].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))) {
    if (m.callName && m.animal) continue;
    if (m.callName) m.animal = faceOf(m.callName.replace(/-\d+$/, "")) ?? (style === "people" ? personOf(m.id) : pickAnimal(m.id).id);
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
 * The owner's rename: `name` (validated, no other manager's current or former name, else 409) or null for a new one. With `donor` (the record a
 * fresh session replaces) `rec` takes the donor's name, former names and face, and the donor keeps the face under "<name>-old".
 */
export function setCallName(rec: ManagerRecord, managers: readonly ManagerRecord[], name: string | null, donor?: ManagerRecord, style: NameStyle = "en", avoid?: NameAvoid): void {
  if (name === null) return assignCallName(rec, managers, style, avoid);
  const call = name.trim().toLowerCase();
  if (!CALL_NAME_RE.test(call)) throw new CliError("callName: use 2-24 characters: lowercase letters, digits and \"-\", starting with a letter");
  // Former names bind only a rename by choice: a recovery (the new session already runs) and keeping one's own name never fail on them.
  const former = !donor && call !== rec.callName;
  if (managers.some((m) => m.id !== rec.id && m.id !== donor?.id && (m.callName === call || (former && m.aliases?.includes(call))))) throw new CliError(`callName: "${call}" is taken by another manager on this device`, 1, "conflict");
  rec.callName = call;
  rec.callNameSource = donor?.callNameSource ?? "owner";
  rec.animal = donor?.animal ?? rec.animal ?? (style === "people" ? personOf(rec.id) : pickAnimal(rec.id).id);
  if (donor) {
    // Who calls a former name means the chat that goes on, not the replaced one.
    if (donor.aliases?.length) rec.aliases = [...new Set([...(rec.aliases ?? []), ...donor.aliases])];
    delete donor.aliases;
    donor.callName = earlierCall(call, callsOf(managers.filter((m) => m.id !== donor.id)));
    donor.animal = rec.animal;
    donor.callNameSource = "auto";
  }
}
