import { titleText } from "../control/message.mark.ts";
import { homedir, userInfo } from "node:os";
import { displayPath, tildifyDeep } from "../claude/path.display.ts";
import { CliError } from "../cli.error.ts";
import type { WaitingOn } from "../host/waiting.on.ts";

// Privacy mode (screenshots, screen sharing): one flag per dashboard process. Every server module that holds machine
// details asks `isPrivacy()` before it reads or sends them, so the API never carries the data (CSS hiding would still ship it).

let on = false;

/** True while privacy mode is on. */
export const isPrivacy = (): boolean => on;

/** Turns privacy mode on or off for this dashboard process. */
export function setPrivacy(value: boolean): void {
  on = value;
}

const W = "\\p{L}\\p{M}\\p{N}_"; // `\w` for any script
const ABS_PATH = new RegExp(`(?<![${W}.~:/-])/(?:[${W}.@+-]+/)+[${W}.@+-]*`, "gu");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** `text` with the home dir, however it is spelled (spaces kept or shell-escaped, NFC or NFD), replaced by `shown`. */
function maskHome(text: string, home: string, shown: string): string {
  if (!home || home === "/") return text;
  const spellings = [home, home.normalize("NFC"), home.normalize("NFD")].flatMap((h) => [h, h.replaceAll(" ", "\\ ")]);
  return [...new Set(spellings)].reduce((t, h) => t.replace(new RegExp(`(?<![${W}.~-])${escape(h)}(?![${W}.-])`, "gu"), shown), text);
}

/** `text` with every absolute path shortened to its `~` form under HOME, or `[path]` outside it; unchanged outside privacy mode. */
export function maskPaths(text: string): string {
  if (!on) return text;
  // The home dirs go first, as exact text: one with a space in it can't be told apart by a pattern. `userInfo` is the
  // account's real home when HOME is overridden (a demo home).
  const homes: [string, string][] = [[process.env.HOME || homedir(), "~"], [userInfo().homedir, "[home]"]];
  return homes.reduce((t, [h, shown]) => maskHome(t, h, shown), text).replace(/\[home\][^\s"'`)]*/g, "[path]").replace(ABS_PATH, (p) => {
    const shown = displayPath(p);
    return shown.startsWith("~") ? shown : "[path]";
  });
}

// A path outside HOME is named by its content: the same in every process, so a stale tab or bookmark can never mean
// another folder. This keeps the way back, for the names this process gave out; null = two paths share that name.
// ponytail: kept for the life of the process, one entry per path shown.
const outside = new Map<string, string | null>();
const NAME_CHARS = 8;
const shortHash = (path: string): string => new Bun.CryptoHasher("sha256").update(path).digest("hex").slice(0, NAME_CHARS);

/** The name of a path outside HOME, `[path 1a2b3c4d]`; `hash` is replaced in tests only. */
export function nameOutside(path: string, hash: (path: string) => string = shortHash): string {
  const name = `[path ${hash(path)}]`;
  const known = outside.get(name);
  outside.set(name, known === undefined || known === path ? path : null);
  return name;
}

/** One path as the page may show it in privacy mode: `~/...` under HOME, else its `[path 1a2b3c4d]` name; unchanged outside privacy mode. */
export function privatePath(path: string): string {
  if (!on) return path;
  const shown = displayPath(path);
  return shown.startsWith("~") ? shown : nameOutside(path);
}

/** The path a `privatePath` name stands for; anything that is no such name is returned as is. A name that leads to no single folder is a 400: it must never be guessed. */
export function pathOfId(id: string): string {
  const tilde = process.platform === "win32" ? /^~[\\/]/ : /^~\//; // displayPath shows `~\` on Windows only
  if (id === "~" || tilde.test(id)) return `${process.env.HOME || homedir()}${id.slice(1)}`;
  if (!id.startsWith("[path")) return id;
  const path = outside.get(id);
  if (!path) throw new CliError(`no single folder is known as "${id}": reload the page and choose it again`);
  return path;
}

/** `pathOfId` for a read's filter: a name that leads to no single folder is kept as it is, which is no folder's path, so it matches nothing. */
export const pathFilter = (id: string): string => (id.startsWith("[path") ? outside.get(id) ?? id : pathOfId(id));

/** A Work board summary as the page may see it: its line and step name commands and task titles, so paths in them are masked. */
export const privateBoard = <B extends { line: string; step: string | null }>(b: B): B => ({ ...b, line: maskPaths(b.line), step: b.step && maskPaths(b.step) });

/** A manager record as the page may see it. */
export const privateRecord = <T extends { cwd: string; transcriptPath: string | null; title?: string; waitingOn?: WaitingOn | null; board?: { line: string; step: string | null }; lastError?: { message: string; raw?: string } }>(m: T): T =>
  ({ ...m, ...(m.board ? { board: privateBoard(m.board) } : {}), ...(m.title ? { title: maskPaths(m.title) } : {}), cwd: privatePath(m.cwd), transcriptPath: m.transcriptPath && privatePath(m.transcriptPath),
    // A turn error's words and raw Details quote stderr and API text, which may name paths.
    ...(m.lastError ? { lastError: { ...m.lastError, message: maskPaths(m.lastError.message), ...(m.lastError.raw ? { raw: maskPaths(m.lastError.raw) } : {}) } } : {}),
    ...(m.waitingOn?.kind === "workers" ? { waitingOn: { ...m.waitingOn, workers: m.waitingOn.workers.map((w) => ({ ...w, task: maskPaths(w.task) })) } } : {}) });

/** A session row as the page may see it: no absolute path in the title or the project. */
export const privateSession = <T extends { title: string | null; project_cwd: string | null }>(s: T): T =>
  ({ ...s, title: maskTitle(s.title), project_cwd: s.project_cwd && privatePath(s.project_cwd) });

interface AskedQuestion { question?: unknown; options?: { label?: unknown }[] }
/**
 * An approval as the page may see it: HOME hidden, the rest readable, since the owner decides by it. A question's text and
 * its options' labels are what the answer is matched by, so they stay as they are.
 */
export function privateApproval(a: unknown): unknown {
  if (!on) return a;
  const shown = tildifyDeep(a);
  const { kind, input } = (a ?? {}) as { kind?: unknown; input?: { questions?: AskedQuestion[] } };
  if (kind !== "question" || !Array.isArray(input?.questions)) return shown;
  (shown as { input: { questions: unknown[] } }).input.questions = input.questions.map((q) => ({
    ...(tildifyDeep(q) as object), question: q.question,
    ...(Array.isArray(q.options) ? { options: q.options.map((o) => ({ ...(tildifyDeep(o) as object), label: o.label })) } : {}),
  }));
  return { ...(shown as object), ...("answers" in (a as object) ? { answers: (a as { answers: unknown }).answers } : {}) };
}

/** `maskPaths` after hiding `paths` whole, so one with spaces in it is not left half visible. */
export const maskKnown = (text: string, paths: readonly string[]): string =>
  maskPaths(on ? paths.filter(Boolean).reduce((t, p) => t.replaceAll(p, privatePath(p)), text) : text);

/** `value` with `maskPaths` applied to every string inside it (copied, never mutated). */
export function maskDeep(value: unknown): unknown {
  if (typeof value === "string") return maskPaths(value);
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v)]));
  return value;
}

/** `maskPaths` for a nullable title; a command's sender mark is dropped first, so old stored titles read clean too. */
export const maskTitle = (title: string | null): string | null => (title === null ? null : maskPaths(titleText(title)));
