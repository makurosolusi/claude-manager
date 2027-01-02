// The owner's latest words to each manager (T-940 A2). The host writes them at delivery, only for a turn it knows came from the
// owner; a manager may then message a manager elsewhere that these words name. The app-dir floor keeps agents from writing here.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import type { Entry } from "../peers/peers.directory.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import type { TurnFrom } from "./manager.delivery.ts";
import { ORDINARY_WORDS, wordsOf } from "./manager.name.rules.ts";

export const OWNER_WORDS_MS = 30 * 60_000;
/** The latest messages that count as recent: the one that named a manager survives short follow-ups ("kirim apa kabar"). */
const RECENT = 3;
/** Kept for `ownerSaid` alone. */
const KEEP_MS = 24 * 60 * 60_000, KEEP = 12;
const TEXT_MAX = 2000, END_MAX = 1000;
const DEVICE_PART_MIN = 4;
/** Words device names share, so saying one does not name a particular device. */
const DEVICE_STOP = new Set(["macbook", "laptop", "desktop", "computer", "komputer", "device", "imac", "mini", "studio", "server", "home", "office", "phone", "local", "windows", "linux"]);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** end: how a message longer than `text` ends; for `ownerSaid` alone. message: the id of the message; files from before have none. read: when a message that waited was handed to the chat. */
interface Said { text: string; at: number; end?: string; message?: string; read?: number }

const dir = () => join(appDir(), "host", "owner-words");
const pathOf = (id: string): string | null => (ID_RE.test(id) ? join(dir(), `${id}.json`) : null);

/**
 * The owner's own words in a turn, or null when it is not one. `ownerTry` is set only by the owner's channels (dashboard,
 * owner CLI, Telegram), never by an agent's `send`. A Telegram turn is an "app" turn that opens with TELEGRAM_LABEL: the
 * app's own lines are dropped. A forwarded message and the app asking again carry no such label.
 */
export function ownerWordsOf(text: string, from: TurnFrom, ownerTry: boolean): string | null {
  if (!ownerTry) return null;
  if (text.startsWith(TELEGRAM_LABEL)) return text.split("\n").filter((l) => !l.startsWith(APP_MARK)).join("\n") || null;
  return from === "owner" ? text : null;
}

function read(path: string): Said[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((s): s is Said => typeof s?.text === "string" && typeof s?.at === "number") : [];
  } catch {
    return []; // hand-broken: names nobody, and the owner's next message rewrites it
  }
}

function store(path: string, said: readonly Said[]): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(said), { mode: 0o600 });
  renameSync(tmp, path);
}

/** What the three rules below go by: the 30 minutes begin when the chat got the message, however long it waited. */
const recent = (path: string, now: number): Said[] => read(path).filter((s) => now - (s.read ?? s.at) < OWNER_WORDS_MS).slice(-RECENT);

/** The end of a long message, as a "don't" may stand there. Cut inside a quoted line it stays a quote. */
function endOf(text: string): string | undefined {
  if (text.length <= TEXT_MAX) return undefined;
  const at = Math.max(TEXT_MAX, text.length - END_MAX);
  return (text[text.lastIndexOf("\n", at - 1) + 1] === ">" ? "> " : "") + text.slice(at);
}

/** Keeps `text`, secrets masked, as the owner's latest words to manager `id`. `message`: its id; one that is noted already keeps the time he sent it. Throws on an I/O error. */
export function noteOwnerWords(id: string, text: string, now = Date.now(), message?: string): void {
  const path = pathOf(id);
  if (!path) throw new Error("keep the owner's words: bad manager id");
  assertTestWriteSafe(path);
  const before = read(path);
  if (message && before.some((s) => s.message === message)) return store(path, before.map((s) => (s.message === message ? { ...s, read: now } : s)));
  const masked = redactSecrets(text), end = endOf(masked);
  const said = [...before.filter((s) => now - s.at < KEEP_MS), { text: masked.slice(0, TEXT_MAX), at: now, ...(end ? { end } : {}), ...(message ? { message } : {}) }];
  const tmp = `${path}.${process.pid}.tmp`;
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, JSON.stringify(said.slice(-KEEP)), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Drops the newest entry that holds `text`: he took that message back before it was read. Throws on an I/O error. */
export function dropOwnerWords(id: string, text: string): void {
  const path = pathOf(id);
  if (!path) return;
  assertTestWriteSafe(path);
  const said = read(path);
  const at = said.findLastIndex((s) => s.text === redactSecrets(text).slice(0, TEXT_MAX));
  if (at >= 0) store(path, said.toSpliced(at, 1));
}

export function forgetOwnerWords(id: string): void {
  const path = pathOf(id);
  if (path) rmSync(path, { force: true });
}

const wholeWords = (name: string): RegExp =>
  new RegExp(String.raw`(?<![\p{L}\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, String.raw`\s+`)}(?![\p{L}\p{N}])`, "iu");

const usable = (names: readonly (string | undefined)[]): string[] => names.map((n) => n?.trim().normalize("NFC").toLowerCase() ?? "").filter((n) => n.length > 1);

/** Its project and the telling parts of its device name; the owner's own name in a device name points at no device. */
const placeNames = (e: Entry, { people, owner }: Known): string[] => usable([
  e.project,
  ...(people ? wordsOf(e.deviceName).filter((p) => p.length >= DEVICE_PART_MIN && !DEVICE_STOP.has(p) && !owner?.has(p)) : []),
]);

/** What the owner may call its place next to its name: the project, and any word of the device name, short and shared ones too. */
const nextToName = (e: Entry, { people, owner }: Known): string[] => usable([
  e.project,
  ...(people ? wordsOf(e.deviceName).filter((p) => !owner?.has(p)) : []),
]);

/** True when exactly `target` goes by `name` among `all`: current names count before former ones. */
function soleHolder(all: readonly Entry[], name: string, target: Entry): boolean {
  const current = all.filter((e) => usable([e.call, e.name]).includes(name));
  const holders = current.length ? current : all.filter((e) => usable(e.aliases ?? []).includes(name));
  return holders.length === 1 && holders[0]!.handle === target.handle;
}

/** A name the owner writes without meaning a manager: an everyday word, or a person's name (`people` null: unknown, so any). */
const needsAt = (name: string, people: ReadonlySet<string> | null): boolean =>
  ORDINARY_WORDS.has(name) || !people || wordsOf(name).every((w) => people.has(w));

/** True when the owner wrote anything to manager `managerId` in the last 30 minutes. */
export function ownerSpoke(managerId: string, now = Date.now()): boolean {
  const path = pathOf(managerId);
  return !!path && recent(path, now).length > 0;
}

/** His messages to `managerId` in the last 24 hours, oldest first. Only for the question whether he ordered a step himself (owner.orders.ts). Throws on an I/O error. */
export function ownerSaid(managerId: string, now = Date.now()): { text: string; at: number; message?: string }[] {
  const path = pathOf(managerId);
  if (!path) return [];
  return read(path).filter((s) => now - s.at < KEEP_MS).slice(-KEEP)
    .map(({ text, at, end, message }) => ({ text: typeof end === "string" ? `${text}\n…\n${end}` : text, at, ...(message ? { message } : {}) }));
}

/** English and Indonesian words that say the owner wants his messages read (T-954): a plain "hi" must not unlock them. */
const READ_WORDS = /(?<![\p{L}\p{N}])(?:pesan(?:nya|ku|mu)?|(?:mem|di)?baca(?:kan|in|lah|nya)?|messages?|read|inbox|kotak\s+masuk)(?![\p{L}\p{N}])/iu;

/**
 * True when the owner's recent words to `managerId` ask to read messages (the words) or name one of `names` (a person or
 * manager). An everyday word or the owner's own name (`owner` null: unknown, so any) counts only as "@name".
 */
export function ownerAskedToRead(managerId: string, names: readonly string[], now = Date.now(), owner: ReadonlySet<string> | null = new Set()): boolean {
  const path = pathOf(managerId);
  if (!path) return false;
  const said = recent(path, now).map((s) => s.text);
  if (!said.length) return false;
  const named = usable(names).map((n) => (needsAt(n, owner) ? `@${n}` : n));
  return said.some((t) => READ_WORDS.test(t) || named.some((n) => wholeWords(n).test(t.normalize("NFC"))));
}

/** A full call address, "@kambing@project.device"; a sentence's closing dots are not part of it. */
const ADDRESS_RE = /@[\p{L}\p{N}_-]+@[\p{L}\p{N}_.-]+/gu;

/** What the gate knows besides the words: every known manager, people's names and the owner's (null: they can't be read). */
export interface Known { all: readonly Entry[]; people: ReadonlySet<string> | null; owner: ReadonlySet<string> | null }

/**
 * True when words the owner gave manager `managerId` in the last 30 minutes clearly name `target`. A full address names only
 * the manager whose own `callAddress` (built by this computer) it is; only the words around addresses are matched further:
 * its project or device, or a name no other known manager has (an everyday word or a person's name only as "@name"), or its
 * name together with its project or device in one message when no other manager there has it. A friend's device chose its
 * managers' names, project and label, so for those only the full address or "@callname" counts.
 */
export function ownerNamed(managerId: string, target: Entry, known: Known, now = Date.now()): boolean {
  const path = pathOf(managerId);
  if (!path) return false;
  const said = recent(path, now).map((s) => s.text);
  const own = target.callAddress?.toLowerCase();
  if (said.some((t) => (t.match(ADDRESS_RE) ?? []).some((a) => a.slice(1).replace(/\.+$/, "").toLowerCase() === own))) return true;
  const rest = said.map((t) => t.replace(ADDRESS_RE, " ").normalize("NFC"));
  const says = (n: string): boolean => rest.some((t) => wholeWords(n).test(t));
  if (target.friend) return usable([target.call]).some((n) => soleHolder(known.all, n, target) && says(`@${n}`));
  if (placeNames(target, known).some((n) => says(ORDINARY_WORDS.has(n) ? `@${n}` : n))) return true;
  const names = usable([target.call, ...(target.aliases ?? []), target.name]);
  if (names.some((n) => soleHolder(known.all, n, target) && says(needsAt(n, known.people) ? `@${n}` : n))) return true;
  return rest.some((t) => names.some((n) => {
    if (!wholeWords(n).test(t)) return false;
    // A word that is the name itself is no place.
    const placed = (e: Entry) => nextToName(e, known).some((p) => p !== n && wholeWords(p).test(t));
    return placed(target) && soleHolder(known.all.filter(placed), n, target);
  }));
}
