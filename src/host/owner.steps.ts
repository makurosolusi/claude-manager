// What already happened in a manager's chat on the owner's word, and what he said No to (T-2812): beside his own words (owner.words.ts),
// for the question whether he ordered a step himself (desktop.asked.ts). The desktop and the browser write and read the same file.
// The app-dir floor keeps agents from writing here.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { withFileLock } from "../browser/browser.lock.ts";
import { redactSecrets } from "../policy/secret.redact.ts";

/** Older steps are forgotten, as his messages are (owner.orders.ts): an order that still stands must not count again once it was carried out. */
export const PAST_MS = 7 * 24 * 60 * 60_000;
/** The newest of each kind: many steps done one after the other must not push a No out, nor the order that an earlier one used up. */
const KEEP = 300;
const DOES_MAX = 300, PLACE_MAX = 200;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** does: the step in the app's own words, never the text typed into a field. place: the program and its window. */
export interface StepPlace { does: string; place: string }
/** done: it ran by his order or after his yes. no: he was asked and said No. */
export interface PastStep extends StepPlace { how: "done" | "no"; at: number }

const dir = () => join(appDir(), "host", "owner-steps");
const pathOf = (id: string): string => {
  if (!ID_RE.test(id)) throw new Error("the steps of a chat: bad manager id");
  return join(dir(), `${id}.json`);
};

const short = (text: string, max: number): string => Array.from(redactSecrets(text)).slice(0, max).join("");
/** A step as it is kept, so that the same step is found again. */
export const keptForm = ({ does, place }: StepPlace): StepPlace => ({ does: short(does, DOES_MAX), place: short(place, PLACE_MAX) });

const isPast = (s: unknown): s is PastStep => {
  const { how, does, place, at } = (s ?? {}) as Record<string, unknown>;
  return (how === "done" || how === "no") && typeof does === "string" && typeof place === "string" && typeof at === "number";
};

/** The steps in a file's text; null when it is broken or another chat's. */
function parse(text: string, id: string): PastStep[] | null {
  try {
    const v = JSON.parse(text) as { id?: unknown; steps?: unknown } | null;
    return v?.id === id && Array.isArray(v.steps) && v.steps.every(isPast) ? v.steps : null;
  } catch {
    return null; // not JSON: broken by hand
  }
}

/** The file's steps, null when it is broken. Throws on an I/O error. */
function read(path: string, id: string): PastStep[] | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  return parse(text, id);
}

/** Oldest first, of the last 7 days. Throws when the file cannot be read or is broken: then nobody knows what he said No to. */
export function pastSteps(id: string, now = Date.now()): PastStep[] {
  const path = pathOf(id), steps = read(path, id);
  if (!steps) throw new Error(`read ${path}: not the steps of this chat`);
  return steps.filter((s) => now - s.at < PAST_MS);
}

/** Keeps a step, secrets masked. A broken file is begun anew. Throws on an I/O error. */
export function notePastStep(id: string, { how, ...step }: StepPlace & Pick<PastStep, "how">, now = Date.now()): void {
  const path = pathOf(id);
  assertTestWriteSafe(path);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  withFileLock(`${path}.lock`, `the steps of ${id}`, () => {
    const fresh = (read(path, id) ?? []).filter((s) => now - s.at < PAST_MS);
    const same = fresh.filter((s) => s.how === how), dropped = new Set(same.slice(0, Math.max(0, same.length + 1 - KEEP)));
    const steps = [...fresh.filter((s) => !dropped.has(s)), { how, ...keptForm(step), at: now }];
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ id, steps }), { mode: 0o600 });
    renameSync(tmp, path);
  });
}

/** The chat is deleted: nothing of it stays, and a lock left by a crash goes too. */
export function forgetPastSteps(id: string): void {
  if (!ID_RE.test(id)) return;
  const path = pathOf(id);
  for (const file of [path, `${path}.lock`]) rmSync(file, { force: true });
}
