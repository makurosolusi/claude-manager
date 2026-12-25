import type { SoundEvent, SoundInfo } from "../../sounds/sounds.types.ts";
import { ApiWriteError, getSession, loadSession, sendJson } from "./api.write.ts";
import { words } from "../../lang/lang.ts";

export const SOUNDS_PATH = "/api/sounds";
const ANY = "*";

export type { SoundEvent };
export type SoundOption = SoundInfo;
export interface LegacyHook { event: "Notification" | "Stop"; file: string; index: number }
export interface SoundsView {
  events: Record<SoundEvent, string | null>;
  volume: number;
  available: SoundOption[];
  legacy: LegacyHook[];
}

export const EVENT_SAY = words(
  {
    confirm: "Claude asks for permission", request: "A message needs your yes or no", message: "A message for a manager", chat: "A private chat message",
    report: "A report appears", turn_end: "Turn ended", all_done: "All tasks done", browser_open: "A browser opens",
  },
  {
    confirm: "Claude meminta izin", request: "Pesan butuh ya atau tidak dari Anda", message: "Pesan untuk manager", chat: "Pesan chat pribadi",
    report: "Laporan tampil", turn_end: "Giliran selesai", all_done: "Semua tugas selesai", browser_open: "Browser dibuka",
  },
);
/** Label (in the current language) and order of the events. */
export const EVENTS: readonly { id: SoundEvent; label: string }[] = (["confirm", "request", "message", "chat", "report", "turn_end", "all_done", "browser_open"] as const)
  .map((id) => ({ id, get label(): string { return EVENT_SAY()[id]; } }));
/** The `?focus=` target of an event's row. */
export const soundSpot = (id: SoundEvent): string => `sound-${id}`;

/** Upload limit and accepted extensions, checked here before sending (the server checks again). */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const UPLOAD_EXTENSIONS = ["mp3", "wav", "aiff", "aif", "m4a"] as const;
export const UPLOAD_ACCEPT = UPLOAD_EXTENSIONS.map((e) => `.${e}`).join(",");

/** Why `file` cannot be uploaded, or null. */
export function uploadProblem(file: { name: string; size: number }): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!(UPLOAD_EXTENSIONS as readonly string[]).includes(ext)) return `Use a ${UPLOAD_EXTENSIONS.join(", ")} file.`;
  if (file.size > MAX_UPLOAD_BYTES) return `The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`;
  if (file.size === 0) return "The file is empty.";
  return null;
}

/** Message to show for a failed call. */
export const soundsError = (e: unknown): string => (e instanceof ApiWriteError ? e.serverMessage : e instanceof Error ? e.message : String(e));

export const getSounds = async (): Promise<SoundsView> => {
  const res = await fetch(SOUNDS_PATH, { cache: "no-store" });
  if (!res.ok) throw new Error(`GET ${SOUNDS_PATH} failed (${res.status}): ${res.statusText}`);
  return (await res.json()) as SoundsView;
};
export const setSound = (event: SoundEvent, sound: string | null) => sendJson<unknown>("PUT", SOUNDS_PATH, { event, sound }, ANY);
export const setVolume = (volume: number) => sendJson<unknown>("PUT", SOUNDS_PATH, { volume }, ANY);
export const testSound = (target: { event: SoundEvent } | { sound: string }) => sendJson<unknown>("POST", `${SOUNDS_PATH}/test`, target, ANY);
/** What adopt did: the hooks moved into settings, the ones left alone (with why), and the settings backup path. */
export interface AdoptResult { adopted: { event: LegacyHook["event"]; file: string; id: string }[]; skipped: { event: LegacyHook["event"]; file: string; reason: string }[]; backup: string | null }
export const adoptSounds = () => sendJson<AdoptResult>("POST", `${SOUNDS_PATH}/adopt`, {}, ANY);

/** Uploads one file (multipart; sendJson only sends JSON); resolves with the new sound's id. */
export async function uploadSound(file: File): Promise<{ id: string }> {
  const path = `${SOUNDS_PATH}/upload`;
  const run = async () => {
    const form = new FormData();
    form.append("file", file);
    try {
      return await fetch(path, { method: "POST", headers: { "X-CM-Token": (getSession() ?? (await loadSession())).token ?? "" }, body: form });
    } catch (err) {
      throw new Error(`POST ${path} failed: network error (${(err as Error).message})`, { cause: err });
    }
  };
  let res = await run();
  let err = res.ok ? null : ((await res.json().catch(() => null)) as { error?: string } | null);
  if (res.status === 403 && /token/i.test(err?.error ?? "")) {
    await loadSession();
    res = await run();
    err = res.ok ? null : ((await res.json().catch(() => null)) as { error?: string } | null);
  }
  if (!res.ok) throw new ApiWriteError("POST", path, res.status, err?.error ?? res.statusText);
  return (await res.json()) as { id: string };
}
