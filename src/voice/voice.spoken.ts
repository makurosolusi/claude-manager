import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";

// Which owner message was spoken (speech-to-text) rather than typed, per manager: the host writes it when a dictated
// message is sent, the UserPromptSubmit hook (hook.context.ts) reads it to tell the manager. Only a hash and the length
// of the text are kept, never the text.

/** How long a recorded spoken message still marks the prompt that carries it. */
export const SPOKEN_TTL_MS = 10 * 60_000;

/** How a manager talks when its reply is heard; nothing about sound belongs here. */
export const TALK_LINE = "He hears what you write, now and in your later reports on this, so write it the way you would say it to him in the room, in his language and your usual form of address. All of it is read aloud, so being heard is no reason to say less: what you found or did, why, what it means for him and what comes next, until he can go on without asking you again. Short sentences that lead into each other, now a very short one, now a longer calm one; mostly calm. Words people say aloud, verbs instead of official nouns, round numbers, and honest doubt where you have it. One or two spoken particles in a whole reply at most, each for a reason and joined to its words, never alone (Indonesian: nah, oh, jadi, soalnya, cuma, kok, sih, ya). \"...\" only before a word that deserves a pause. A dry, light remark only now and then, about something just said, never about errors, bad news, urgency, money or deletion. No label lines, lists, tables, brackets or emoji, except what your report form asks for.";

/** Told on a turn whose owner message was spoken and transcribed. */
export const SPOKEN_LINE = "This owner message was spoken and transcribed (speech-to-text): expect mis-heard words; ask back if a key word is unclear. Answer easy to listen to, and as complete as in writing.";

/** `aloud`: he called the manager, so the answer is read to him. */
interface SpokenEntry { at: number; hash: string; len: number; aloud?: true }
type SpokenMap = Record<string, SpokenEntry>;

export const spokenPath = (): string => join(appDir(), "voice", "spoken.json");
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

function readSpoken(): SpokenMap {
  try {
    const raw: unknown = JSON.parse(readFileSync(spokenPath(), "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as SpokenMap) : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

/** Records `text` as the last spoken message to `managerId`; entries past SPOKEN_TTL_MS are dropped. A failure is one log line. */
export function recordSpoken(managerId: string, text: string, log: (line: string) => void, now = Date.now(), aloud = false): void {
  const owner = text.trim();
  if (!owner) return;
  try {
    let map: SpokenMap = {};
    try {
      map = readSpoken();
    } catch (err) {
      log(`voice: spoken.json unreadable (${(err as Error).name}); starting it over`);
    }
    const kept: SpokenMap = Object.fromEntries(Object.entries(map).filter(([, e]) => typeof e?.at === "number" && now - e.at < SPOKEN_TTL_MS));
    kept[managerId] = { at: now, hash: sha256(owner), len: owner.length, ...(aloud ? { aloud: true as const } : {}) };
    mkdirSync(dirname(spokenPath()), { recursive: true });
    atomicWrite(spokenPath(), new TextEncoder().encode(JSON.stringify(kept)), { mode: 0o600 });
  } catch (err) {
    log(`voice: recording the spoken message for ${managerId} failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
  }
}

/**
 * The spoken message recorded for `managerId` less than SPOKEN_TTL_MS ago that `prompt` carries, else null. The host may put
 * labels or a note ahead of the owner's text, so the prompt matches when it is that text or ends with it on its own line.
 */
export function wasSpoken(managerId: string, prompt: string, now = Date.now()): { aloud: boolean } | null {
  const e = readSpoken()[managerId];
  if (!e || typeof e.at !== "number" || typeof e.hash !== "string" || typeof e.len !== "number" || now - e.at >= SPOKEN_TTL_MS || now < e.at) return null;
  const p = prompt.trim();
  if (p.length < e.len || sha256(p.slice(p.length - e.len)) !== e.hash) return null;
  return p.length === e.len || p[p.length - e.len - 1] === "\n" ? { aloud: e.aloud === true } : null;
}
