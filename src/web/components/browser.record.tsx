import { useState } from "react";
import { Video } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { call, whyOf } from "@/lib/managers.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { length: "Recording length", secs: (n: number) => `${n} s`, busy: (n: number) => `Recording ${n} s…`, record: "Record", saved: (summary: string) => `Saved: ${summary}` },
  { length: "Lama rekaman", secs: (n) => `${n} dtk`, busy: (n) => `Merekam ${n} dtk…`, record: "Rekam", saved: (summary) => `Tersimpan: ${summary}` },
);

/** The lengths the picker offers, in seconds; the owner's click is the order, so 60 needs no more (the CLI allows 120). */
export const RECORD_CHOICES: readonly number[] = [5, 10, 30, 60];
/** The picker starts here, like the command. */
export const RECORD_DEFAULT = 10;

export interface RecordedClip { path: string; summary: string }

/** The route of one session's recording. */
export const recordPath = (id: string): string => `/api/browser/sessions/${encodeURIComponent(id)}/record`;

/** Where the dashboard serves a saved clip from (the browser shots folder is one of its file roots). */
export const clipHref = (path: string): string => `/api/files/serve?${new URLSearchParams({ path })}`;

/** Record button with a length picker; says where the clip was saved and links to it. */
export function RecordButton({ id, disabled }: { id: string; disabled?: boolean }) {
  const [seconds, setSeconds] = useState(RECORD_DEFAULT);
  const [busy, setBusy] = useState(false);
  const [clip, setClip] = useState<RecordedClip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const record = async () => {
    setBusy(true);
    setError(null);
    setClip(null);
    try {
      setClip(await call<RecordedClip>("POST", recordPath(id), { seconds }));
    } catch (e) {
      setError(whyOf(e));
    } finally {
      setBusy(false);
    }
  };
  const t = SAY();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select aria-label={t.length} value={seconds} disabled={busy} onChange={(e) => setSeconds(Number(e.target.value))} className="h-8 rounded-md border border-input bg-background px-1 text-xs max-sm:h-11">
        {RECORD_CHOICES.map((n) => <option key={n} value={n}>{t.secs(n)}</option>)}
      </select>
      <Button size="sm" variant="outline" disabled={busy || disabled} onClick={() => void record()} className="max-sm:min-h-11"><Video aria-hidden />{busy ? t.busy(seconds) : t.record}</Button>
      {clip && <a href={clipHref(clip.path)} target="_blank" rel="noreferrer" className="text-xs underline">{t.saved(clip.summary)}</a>}
      {error && <span role="alert" className="text-xs text-tone-danger-fg">{error}</span>}
    </span>
  );
}
