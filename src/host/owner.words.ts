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

export const OWNER_WORDS_MS = 30 * 60_000;
/** The latest messages kept: the one that named a manager survives short follow-ups ("kirim apa kabar"). */
const KEEP = 3;
const TEXT_MAX = 2000;
const DEVICE_PART_MIN = 4;
/** Words device names share, so saying one does not name a particular device. */
const DEVICE_STOP = new Set(["macbook", "laptop", "desktop", "computer", "komputer", "device", "imac", "mini", "studio", "server", "home", "office", "phone", "local", "windows", "linux"]);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface Said { text: string; at: number }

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

/** Keeps `text`, secrets masked, as the owner's latest words to manager `id`. Throws on an I/O error. */
export function noteOwnerWords(id: string, text: string, now = Date.now()): void {
  const path = pathOf(id);
  if (!path) throw new Error("keep the owner's words: bad manager id");
  assertTestWriteSafe(path);
  const said = [...read(path).filter((s) => now - s.at < OWNER_WORDS_MS), { text: redactSecrets(text).slice(0, TEXT_MAX), at: now }];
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

const namesOf = (e: Entry): string[] => [
  ...[e.call, ...(e.aliases ?? []), e.name, e.project].map((n) => n?.trim() ?? "").filter((n) => n.length > 1),
  ...e.deviceName.split(/[^\p{L}\p{N}]+/u).filter((p) => p.length >= DEVICE_PART_MIN && !DEVICE_STOP.has(p.toLowerCase())),
];

/** True when the owner wrote anything to manager `managerId` in the last 30 minutes. */
export function ownerSpoke(managerId: string, now = Date.now()): boolean {
  const path = pathOf(managerId);
  return !!path && read(path).some((s) => now - s.at < OWNER_WORDS_MS);
}

/** English and Indonesian words that say the owner wants his messages read (T-954): a plain "hi" must not unlock them. */
const READ_WORDS = /(?<![\p{L}\p{N}])(?:pesan(?:nya|ku|mu)?|(?:mem|di)?baca(?:kan|in|lah|nya)?|messages?|read|inbox|kotak\s+masuk)(?![\p{L}\p{N}])/iu;

/** True when the owner's recent words to `managerId` ask to read messages (the words) or name one of `names` (a person or manager). */
export function ownerAskedToRead(managerId: string, names: readonly string[], now = Date.now()): boolean {
  const path = pathOf(managerId);
  if (!path) return false;
  const said = read(path).filter((s) => now - s.at < OWNER_WORDS_MS).map((s) => s.text);
  if (!said.length) return false;
  const named = names.map((n) => n.trim()).filter((n) => n.length > 1);
  return said.some((t) => READ_WORDS.test(t) || named.some((n) => wholeWords(n).test(t)));
}

/** A full call address, "@kambing@project.device"; a sentence's closing dots are not part of it. */
const ADDRESS_RE = /@[\p{L}\p{N}_-]+@[\p{L}\p{N}_.-]+/gu;

/**
 * True when words the owner gave manager `managerId` in the last 30 minutes name `target`. A full address names only the manager
 * whose own `callAddress` (built by this computer) it is; only the words around addresses are matched against its names.
 */
export function ownerNamed(managerId: string, target: Entry, now = Date.now()): boolean {
  const path = pathOf(managerId);
  if (!path) return false;
  const said = read(path).filter((s) => now - s.at < OWNER_WORDS_MS).map((s) => s.text);
  const own = target.callAddress?.toLowerCase();
  if (said.some((t) => (t.match(ADDRESS_RE) ?? []).some((a) => a.slice(1).replace(/\.+$/, "").toLowerCase() === own))) return true;
  const rest = said.map((t) => t.replace(ADDRESS_RE, " "));
  return namesOf(target).some((n) => rest.some((t) => wholeWords(n).test(t)));
}
