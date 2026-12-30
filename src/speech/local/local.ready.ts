// Whether the files of "This computer" are here, and fetching them in the background. The engine itself is not loaded for it.
import type { SpeechRole, UsageRow } from "../speech.types.ts";
import { ensureFiles, type FetchState, fetchState, readyFiles } from "./local.files.ts";
import { LISTEN_SETS, type LocalSet } from "./local.pins.ts";

/** After a failed fetch nothing is tried in the background for this long. */
const RETRY_MS = 10 * 60_000;
/** Speech used within this long counts as in use. */
export const IN_USE_MS = 30 * 24 * 60 * 60_000;
const MB = 1_000_000;

type Log = (line: string) => void;
/** "voice": telling voices apart, the same files for every language. */
export type LocalRole = SpeechRole | "voice";
export interface LocalFiles {
  /** True when everything `role` needs in `lang` is on the disk. */
  here(role: LocalRole, lang: string): boolean;
  /** Starts fetching what is missing, once per set, and returns at once. Never throws. `now`: the owner asked, so a failure a moment ago doesn't hold it back. */
  fetch(role: LocalRole, lang: string, log?: Log, now?: boolean): void;
  /** Read from the disk, and fetching from the moment `fetch` starts; a language this computer can't do reads as the default listening files. */
  state(role: LocalRole, lang: string): FetchState;
}

export interface LocalFilesDeps {
  readyFiles(set: LocalSet): Record<string, string> | null;
  ensureFiles(set: LocalSet): Promise<unknown>;
  fetchState(set: LocalSet): FetchState;
  now(): number;
}

/** The files `role` needs in `lang`; null when this computer can't listen in it. */
export const setOf = (role: LocalRole, lang: string): LocalSet | null => (role !== "listen" ? role : Object.hasOwn(LISTEN_SETS, lang) ? LISTEN_SETS[lang]! : null);

const REAL: LocalFilesDeps = {
  readyFiles, fetchState, now: Date.now,
  ensureFiles: (set) => {
    if (process.env.NODE_ENV === "test") throw new Error("refused under bun test: nothing is downloaded there");
    return ensureFiles(set);
  },
};

export function createLocalFiles(deps: Partial<LocalFilesDeps> = {}): LocalFiles {
  const d = { ...REAL, ...deps };
  const running = new Set<LocalSet>();
  const failedAt = new Map<LocalSet, number>();

  async function run(set: LocalSet, log?: Log): Promise<void> {
    try {
      await d.ensureFiles(set);
      failedAt.delete(set);
      log?.(`speech: the ${set} files of this computer are here`);
    } catch (err) {
      failedAt.set(set, d.now());
      log?.(`speech: the ${set} files of this computer were not fetched: ${(err as Error).message}`);
    } finally {
      running.delete(set);
    }
  }

  return {
    here(role, lang) {
      const set = setOf(role, lang);
      return set !== null && d.readyFiles(set) !== null;
    },
    fetch(role, lang, log, now = false) {
      const set = setOf(role, lang);
      if (!set || running.has(set) || (!now && d.now() - (failedAt.get(set) ?? -Infinity) < RETRY_MS) || d.readyFiles(set)) return;
      running.add(set);
      void run(set, log);
    },
    state(role, lang) {
      const set = setOf(role, lang) ?? "listen";
      const s = d.fetchState(set);
      return running.has(set) && s.state !== "ready" ? { state: "fetching", done: s.done, total: s.total } : s; // the disk says so a moment later
    },
  };
}

/** The one of this process. */
export const localFiles: LocalFiles = createLocalFiles();

/** Why this computer can't do `role` just yet, for the owner. */
export function notHereYet(role: SpeechRole, s: FetchState): string {
  if (s.state === "failed" && s.why) return `This computer can't ${role} yet. ${s.why}`;
  const mb = (bytes: number) => Math.floor(bytes / MB);
  return `This computer is fetching its ${role === "listen" ? "listening" : "speaking"} files: ${mb(s.done)} of ${mb(s.total)} MB done. Try again in a moment.`;
}

/** Fetches what the owner's own use of the last 30 days needs (`lang`: the language he speaks); a try in Settings is no use, a recording is. */
export function fetchInUse(rows: readonly UsageRow[], lang: string, files: LocalFiles, log?: Log): void {
  const used = (role: SpeechRole) => rows.some((r) => r.role === role && (!r.try || r.rec));
  if (used("listen")) {
    files.fetch("listen", lang, log);
    if (setOf("listen", lang) === "listen") files.fetch("listen", "en", log); // an Indonesian owner's English sentences
  }
  if (used("speak")) files.fetch("speak", lang, log);
}
