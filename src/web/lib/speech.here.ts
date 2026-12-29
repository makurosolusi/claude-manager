import { useEffect, useRef } from "react";
import { LISTEN_SETS } from "../../speech/local/local.pins.ts";
import type { ProviderView, SpeechCant, SpeechProviderId, SpeechRole, SpeechView } from "../../speech/speech.types.ts";
import { languageName } from "@/lib/languages.ts";
import { getSpeech, SPEECH_API, speechError } from "@/lib/speech.client.ts";
import { langName } from "@/lib/speech.models.client.ts";
import { sendJson } from "@/lib/api.write.ts";

// Settings › Voice: what the page says about this computer: what it can and can't do, how far its files are, and reading them
// again while they come.

export const HERE: SpeechProviderId = "local";
type FileSet = NonNullable<ProviderView["files"]>[SpeechRole];
export type FileState = FileSet["state"];
const ROLES: readonly SpeechRole[] = ["listen", "speak"];
const MB = 1_000_000;
/** How often the page reads the view again while files come. */
export const FILES_EVERY_MS = 1_000;

/** POST /api/speech/files: starts fetching the files of `role` now. */
export const postSpeechFiles = (role: SpeechRole) => sendJson<SpeechView>("POST", `${SPEECH_API}/files`, { role }, "*");

export const hereOf = (view: SpeechView): ProviderView | undefined => view.providers.find((p) => p.id === HERE);
/** This computer can do `role` in the owner's language, once it has its files. */
export const hereCan = (view: SpeechView, role: SpeechRole): boolean => !!hereOf(view)?.can.includes(role);

/** Why this computer can't do `role`; null = it can (also from an older host, which doesn't say). */
export const cantOf = (view: SpeechView, role: SpeechRole): SpeechCant | null => (view as Partial<SpeechView>).cant?.[role] ?? null;
/** Nothing runs on this computer. */
export const cantRun = (view: SpeechView): boolean => ROLES.every((r) => cantOf(view, r) === "machine");
export const CANT_RUN = "Voice can't run on this computer. It needs 64-bit macOS, Windows, or Linux with glibc. Text works as always.";

/** "Indonesian, Malay, English, Spanish, Italian and Portuguese" */
export function heardLanguages(): string {
  const names = Object.keys(LISTEN_SETS).map(langName);
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
/** `lang`: what the owner speaks, null = not known. */
export const cantHearLine = (lang: string | null): string => `This computer can't hear ${lang ? languageName(lang) : "your language"} yet. It hears ${heardLanguages()}.`;

export const mb = (bytes: number): number => Math.floor(bytes / MB);
/** "12 of 34 MB" */
export const gotWords = (f: Pick<FileSet, "done" | "total">): string => `${mb(f.done)} of ${mb(f.total)} MB`;

const FIRST_TIME: Readonly<Record<SpeechRole, string>> = { listen: "you speak", speak: "a manager speaks to you" };
/** One file set in a line, as its row of the panel says it. */
export function filesLine(f: FileSet, role: SpeechRole): string {
  switch (f.state) {
    case "ready": return `Ready · ${mb(f.total)} MB`;
    case "fetching": return `Getting its files · ${f.done ? gotWords(f) : "starting"}`;
    case "missing": return `Not here yet · ${mb(f.total)} MB. It comes by itself the first time ${FIRST_TIME[role]}.`;
    case "failed": return f.why ?? "Its files could not be fetched.";
  }
}

/** Several file sets as one: the state that matters most, with the sizes of the sets in it. Null = none. */
export function filesTogether(sets: readonly FileSet[]): FileSet | null {
  const state = (["fetching", "failed", "missing", "ready"] as const).find((s) => sets.some((f) => f.state === s));
  if (!state) return null;
  const same = sets.filter((f) => f.state === state);
  const sum = (key: "done" | "total") => same.reduce((n, f) => n + f[key], 0);
  const why = same.find((f) => f.why)?.why;
  return { state, done: sum("done"), total: sum("total"), ...(why ? { why } : {}) };
}

/** Files are on their way: the page keeps reading. */
export const filesComing = (view: SpeechView): boolean => !!hereOf(view) && ROLES.some((r) => hereCan(view, r) && hereOf(view)!.files?.[r].state === "fetching");

/** The files of `role` are not here yet. */
export const notYet = (view: SpeechView, role: SpeechRole): boolean => {
  const f = hereOf(view)?.files?.[role];
  return !!f && f.state !== "ready";
};

export interface FilesWatch {
  current: () => SpeechView | undefined; read: () => Promise<SpeechView>; hidden: () => boolean;
  /** Shows a newer view. */ show: (v: SpeechView) => void; /** Nothing is on its way any more. */ end: () => void; every?: number;
}
/** Reads the view again and again until no file is on its way. Not while the tab is hidden, and an answer older than what the page shows is dropped. Returns stop. */
export function watchFiles(w: FilesWatch): () => void {
  let on = true;
  let timer: ReturnType<typeof setTimeout>;
  const next = () => { if (on) timer = setTimeout(() => void ask(), w.every ?? FILES_EVERY_MS); };
  const ask = async () => {
    if (w.hidden()) return next();
    const before = w.current();
    try {
      const v = await w.read();
      if (!on) return;
      if (w.current() === before) {
        w.show(v);
        if (!filesComing(v)) return w.end();
      }
    } catch (e) {
      console.warn(`voice page: how far the speech files are could not be read: ${speechError(e)}`);
    }
    next();
  };
  next();
  return () => { on = false; clearTimeout(timer); };
}
/** watchFiles for as long as the shown view has files on their way. */
export function useFilesWatch(view: SpeechView | undefined, show: (v: SpeechView) => void, end: () => void): void {
  const last = useRef({ view, show, end });
  last.current = { view, show, end };
  const coming = !!view && filesComing(view);
  useEffect(() => {
    if (!coming) return;
    return watchFiles({ current: () => last.current.view, read: () => getSpeech(), hidden: () => document.hidden, show: (v) => last.current.show(v), end: () => last.current.end() });
  }, [coming]);
}
