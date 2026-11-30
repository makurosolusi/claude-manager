import { useEffect, useId, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { OUTSIDE_EMPTY, OUTSIDE_FORMAT, OUTSIDE_RISK, type OutsideView, outsideError, outsideLine, parseGlobs, saveOutside } from "@/lib/agent.outside.ts";
import { plural } from "@/lib/format.ts";
import { NO_APPLY_TITLE } from "@/lib/policy.status.ts";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";

interface Props {
  view: OutsideView;
  /** The policy page's etag; each write threads the one it returns into the next (Undo). */
  etag: string;
  /** Owner may write (not read-only). */
  canWrite: boolean;
  /** False when the dashboard runs from source and can't apply policy changes. */
  canApply: boolean;
  /** Privacy mode: no paths on screen, and no way to type new ones. */
  privacy: boolean;
  /** A write landed: the page refetches. */
  onChanged: () => void;
}

/** What Undo puts back: the stored value before the change (null = never set, [] = explicitly none). */
interface Saved { text: string; back: string[] | null; undone: boolean }
const TEXTAREA = "min-h-24 w-full rounded-md border bg-background p-2 font-mono text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const BTN = "max-sm:min-h-11";

/** "Outside the project: Off | On: N places" with the globs, plus Off (at once, with Undo) and On (behind a confirm that starts empty). */
export function OutsideAccess({ view, etag, canWrite, canApply, privacy, onChanged }: Props) {
  const id = useId();
  const [tag, setTag] = useState(etag);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setTag(etag), [etag]);

  const label = (globs: string[] | null) => (globs?.length ? `outside access is on for ${plural(globs.length, "place")}` : "outside access is off");
  async function write(globs: string[] | null, back: string[] | null, undone: boolean): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await saveOutside(view.row, globs, tag);
      setTag(res.etag);
      setSaved({ text: `${undone ? "Undone" : "Saved"} · ${view.row}: ${label(globs)}`, back, undone });
      onChanged();
      return true;
    } catch (e) {
      setError(outsideError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  // Off stores an explicit "none" (what `policy set-paths <row> none` stores), never the unset default, so a later change of defaults cannot turn it back on.
  const turnOff = () => write([], view.stored, false);
  const confirmOn = async () => {
    const globs = parseGlobs(text);
    if (!globs.length) return setError(OUTSIDE_EMPTY);
    if (await write(globs, view.stored, false)) setAsking(false);
  };
  const undo = () => { if (saved && !saved.undone) void write(saved.back, saved.back, true); };
  const lock = canApply ? undefined : NO_APPLY_TITLE;

  return (
    <div className="flex flex-col gap-1.5 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px]"><span className="text-muted-foreground">Outside the project: </span><span className="font-medium">{outsideLine(view.globs)}</span></p>
        {canWrite && view.on && <Button size="xs" variant="outline" className={BTN} disabled={busy || !canApply} title={lock} onClick={() => void turnOff()}>Turn off outside access</Button>}
        {canWrite && !view.on && !privacy && <Button size="xs" variant="outline" className={BTN} disabled={busy || !canApply} title={lock} onClick={() => { setText(""); setError(null); setAsking(true); }}>Allow outside access</Button>}
      </div>
      {view.notApplied && <p className="text-xs text-muted-foreground">{view.notApplied}</p>}
      {view.on && (privacy ? <p className="text-xs text-muted-foreground">{PRIVACY_HIDDEN}</p> : (
        <details className="text-xs">
          <summary className="min-h-6 cursor-pointer text-muted-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">Show paths</summary>
          <ul className="mt-1 flex flex-col gap-0.5">{view.globs.map((g) => <li key={g}><code className="font-mono break-all">{g}</code></li>)}</ul>
        </details>
      ))}
      {saved && (
        <NoticeBar tone="success" onClose={() => setSaved(null)}>
          <span className="inline-flex flex-wrap items-center gap-2">
            {saved.text}
            {!saved.undone && <Button size="xs" variant="outline" className={BTN} disabled={busy} onClick={undo}>Undo</Button>}
          </span>
        </NoticeBar>
      )}
      {error && !asking && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <ConfirmDialog open={asking} destructive busy={busy} title={`Allow ${view.row} outside the project?`} confirmLabel="Allow outside access" onCancel={() => setAsking(false)} onConfirm={() => void confirmOn()}
        body={(
          <div className="flex flex-col gap-2">
            <p>{OUTSIDE_RISK}</p>
            <label htmlFor={`${id}-p`} className="text-xs font-medium text-foreground">Paths outside the project</label>
            <textarea id={`${id}-p`} className={TEXTAREA} value={text} spellCheck={false} aria-invalid={!!error} aria-describedby={`${id}-h`} onChange={(e) => setText(e.target.value)} />
            <p id={`${id}-h`} className="text-xs">{OUTSIDE_FORMAT}</p>
            {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
          </div>
        )} />
    </div>
  );
}
