import { useState } from "react";
import { Video } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { fetchServed } from "@/lib/chat.paths.lookup.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { length: "Recording length", secs: (n: number) => `${n} s`, busy: (n: number) => `Recording ${n} s…`, record: "Record", saved: (summary: string) => `Saved: ${summary}`, opening: "Opening the recording…", blocked: "The browser blocked the new tab. Allow pop-ups for this page and try again.", notOpened: (why: string) => `Could not open the recording: ${why}` },
  { length: "Lama rekaman", secs: (n) => `${n} dtk`, busy: (n) => `Merekam ${n} dtk…`, record: "Rekam", saved: (summary) => `Tersimpan: ${summary}`, opening: "Membuka rekaman…", blocked: "Browser memblokir tab baru. Izinkan pop-up untuk halaman ini, lalu coba lagi.", notOpened: (why) => `Gagal membuka rekaman: ${why}` },
);

/** The lengths the picker offers, in seconds; the owner's click is the order, so 60 needs no more (the CLI allows 120). */
export const RECORD_CHOICES: readonly number[] = [5, 10, 30, 60];
/** The picker starts here, like the command. */
export const RECORD_DEFAULT = 10;

export interface RecordedClip { path: string; summary: string }

/** The route of one session's recording. */
export const recordPath = (id: string): string => `/api/browser/sessions/${encodeURIComponent(id)}/record`;

/** How long a clip's blob address is kept for its tab; a load event set here would be lost when the tab leaves its blank page. */
const CLIP_URL_MS = 60_000;

/** Plays a saved clip in a new tab; resolves to a reason when it could not. The file route needs the page token, so a plain link cannot.
 *  The tab is opened first, inside the click, so the popup blocker lets it through. */
export async function openClip(path: string): Promise<string | null> {
  const tab = window.open("", "_blank");
  if (!tab) return SAY().blocked;
  tab.opener = null;
  try {
    const url = URL.createObjectURL(await fetchServed(path));
    tab.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), CLIP_URL_MS);
    return null;
  } catch (e) {
    tab.close();
    return SAY().notOpened(whyOf(e));
  }
}

/** The label of the Record action for a fixed length, as the phone menu says it. */
export const recordLabel = (seconds: number): string => `${SAY().record} ${SAY().secs(seconds)}`;

/** One session's recording: held by the view, so it goes on when the control that started it goes away. */
export function useRecording(id: string) {
  const [seconds, setSeconds] = useState(RECORD_DEFAULT);
  /** The length being recorded, or null when idle. */
  const [recording, setRecording] = useState<number | null>(null);
  const [clip, setClip] = useState<RecordedClip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const open = async (path: string) => {
    setOpening(true);
    setError(null);
    setError(await openClip(path));
    setOpening(false);
  };
  const record = async (length = seconds) => {
    setRecording(length);
    setError(null);
    setClip(null);
    try {
      setClip(await call<RecordedClip>("POST", recordPath(id), { seconds: length }));
    } catch (e) {
      setError(whyOf(e));
    } finally {
      setRecording(null);
    }
  };
  return { seconds, setSeconds, recording, clip, error, opening, open, record };
}

/** Record button with a length picker; says where the clip was saved and opens it. On a phone only the line shows: the menu records. */
export function RecordButton({ rec, disabled }: { rec: ReturnType<typeof useRecording>; disabled?: boolean }) {
  const { seconds, setSeconds, recording, clip, error, opening, open, record } = rec;
  const busy = recording !== null;
  const t = SAY();
  return (
    <span className="inline-flex flex-wrap items-center gap-1 max-sm:contents">
      <span className="contents max-sm:hidden">
        <Select label={t.length} value={seconds} disabled={busy} onChange={(e) => setSeconds(Number(e.target.value))}>
          {RECORD_CHOICES.map((n) => <option key={n} value={n}>{t.secs(n)}</option>)}
        </Select>
        <Button size="sm" variant="outline" disabled={busy || disabled} onClick={() => void record()}><Video aria-hidden className={busy ? "text-tone-danger-fg motion-safe:animate-pulse" : undefined} />{busy ? t.busy(recording) : t.record}</Button>
      </span>
      {busy && <span role="status" className="text-xs text-muted-foreground max-sm:order-last sm:hidden">{t.busy(recording)}</span>}
      {clip && <button type="button" disabled={opening} onClick={() => void open(clip.path)} className="inline-flex cursor-pointer items-center gap-1.5 text-left text-xs underline disabled:cursor-progress max-sm:order-last max-sm:min-h-11">{opening && <ActMark act="web" className="text-current" />}{opening ? t.opening : t.saved(clip.summary)}</button>}
      {error && <span role="alert" className="text-xs text-tone-danger-fg max-sm:order-last">{error}</span>}
    </span>
  );
}
