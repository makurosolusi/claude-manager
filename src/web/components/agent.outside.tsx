import { useId, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { OUTSIDE_EMPTY, OUTSIDE_FORMAT, OUTSIDE_RISK, type OutsideValue, type OutsideView, outsideError, outsideLine, outsideSaved, parseGlobs, saveOutside } from "@/lib/agent.outside.ts";
import { canUndo, CHANGED_ELSEWHERE, type SavePin, writeTag } from "@/lib/etag.pin.ts";
import { NO_APPLY_TITLE } from "@/lib/policy.status.ts";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";

interface Props {
  view: OutsideView;
  /** The policy page's etag. Undo and an open dialog stay pinned to the one they started from. */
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

/** What Undo puts back: the stored value before the change (see `OutsideValue`). */
interface Saved { text: string; back: OutsideValue; undone: boolean }
const TEXTAREA = "min-h-24 w-full rounded-md border bg-background p-2 font-mono text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const BTN = "max-sm:min-h-11";

/** "Saved · …" with Undo while nothing newer was saved. */
export function OutsideSaved({ text, canUndo: undo, busy, onUndo, onClose }: { text: string; canUndo: boolean; busy: boolean; onUndo: () => void; onClose: () => void }) {
  return (
    <NoticeBar tone="success" onClose={onClose}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {text}
        {undo && <Button size="xs" variant="outline" className={BTN} disabled={busy} onClick={onUndo}>Undo</Button>}
      </span>
    </NoticeBar>
  );
}

/** Body of the On dialog; `stale` = the policy changed since it was opened. */
export function OnDialogBody({ stale, text, error, onText }: { stale: boolean; text: string; error: string | null; onText: (t: string) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <p>{OUTSIDE_RISK}</p>
      <label htmlFor={`${id}-p`} className="text-xs font-medium text-foreground">Paths outside the project</label>
      <textarea id={`${id}-p`} className={TEXTAREA} value={text} spellCheck={false} aria-invalid={!!error} aria-describedby={`${id}-h`} onChange={(e) => onText(e.target.value)} />
      <p id={`${id}-h`} className="text-xs">{OUTSIDE_FORMAT}</p>
      {(stale || error) && <p role="alert" className="text-xs text-tone-danger-fg">{stale ? CHANGED_ELSEWHERE : error}</p>}
    </div>
  );
}

/** "Outside the project: Off | On: N places" with the globs, plus Off (at once, with Undo) and On (behind a confirm that starts empty). */
export function OutsideAccess({ view, etag, canWrite, canApply, privacy, onChanged }: Props) {
  const [pin, setPin] = useState<SavePin | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  /** The etag the open On dialog started from, with the value to undo to; null = closed. */
  const [asking, setAsking] = useState<{ tag: string; back: OutsideValue } | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const tag = writeTag(pin, etag);
  const stale = asking !== null && asking.tag !== tag;

  async function write(value: OutsideValue, back: OutsideValue, undone: boolean, ifMatch: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await saveOutside(view.row, value, ifMatch);
      setPin({ etag: res.etag, page: etag });
      setSaved({ text: outsideSaved(view.row, value, undone), back, undone });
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
  const turnOff = () => write([], view.stored, false, tag);
  const confirmOn = async () => {
    if (!asking || stale) return; // the dialog says why
    const globs = parseGlobs(text);
    if (!globs.length) return setError(OUTSIDE_EMPTY);
    if (await write(globs, asking.back, false, asking.tag)) setAsking(null);
  };
  const undo = () => { if (saved && !saved.undone && pin) void write(saved.back, saved.back, true, pin.etag); };
  const lock = canApply ? undefined : NO_APPLY_TITLE;

  return (
    <div className="flex flex-col gap-1.5 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px]"><span className="text-muted-foreground">Outside the project: </span><span className="font-medium">{outsideLine(view.count)}</span></p>
        {canWrite && view.on && <Button size="xs" variant="outline" className={BTN} disabled={busy || !canApply} title={lock} onClick={() => void turnOff()}>Turn off outside access</Button>}
        {canWrite && !view.on && !privacy && <Button size="xs" variant="outline" className={BTN} disabled={busy || !canApply} title={lock} onClick={() => { setText(""); setError(null); setAsking({ tag, back: view.stored }); }}>Allow outside access</Button>}
      </div>
      {view.notApplied && <p className="text-xs text-muted-foreground">{view.notApplied}</p>}
      {view.on && (privacy || !view.globs.length ? <p className="text-xs text-muted-foreground">{PRIVACY_HIDDEN}</p> : (
        <details className="text-xs">
          <summary className="min-h-6 cursor-pointer text-muted-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">Show paths</summary>
          <ul className="mt-1 flex flex-col gap-0.5">{view.globs.map((g) => <li key={g}><code className="font-mono break-all">{g}</code></li>)}</ul>
        </details>
      ))}
      {saved && <OutsideSaved text={saved.text} canUndo={!saved.undone && canUndo(pin, etag)} busy={busy} onUndo={undo} onClose={() => setSaved(null)} />}
      {error && !asking && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <ConfirmDialog open={asking !== null} destructive busy={busy} title={`Allow ${view.row} outside the project?`} confirmLabel="Allow outside access" onCancel={() => setAsking(null)} onConfirm={() => void confirmOn()}
        body={<OnDialogBody stale={stale} text={text} error={error} onText={setText} />} />
    </div>
  );
}
