import { useState } from "react";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { archiveFailure, EMPTY_STAYS_ARCHIVED, saveArchiveSetting, SETTINGS_PATH } from "@/lib/sessions.archive.ts";
import type { SessionSettingsResponse } from "../../server/dashboard.types.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const DANGER = "border-tone-danger-border text-tone-danger-fg hover:bg-tone-danger-bg/70";

interface BulkBarProps { count: number; archived: boolean; busy: boolean; onArchive: () => void; onUnarchive: () => void; onForget: () => void; onClear: () => void; /** Picked rows the empty rule keeps archived; Unarchive is disabled when all are. */ empty?: number }

/** Sticky bar shown while sessions are selected: Archive (normal view) or Unarchive + Delete permanently (archived view), and Clear. */
export function SessionBulkBar({ count, archived, busy, onArchive, onUnarchive, onForget, onClear, empty = 0 }: BulkBarProps) {
  if (count === 0) return null;
  const onlyEmpty = empty === count;
  return (
    <div role="region" aria-label="Selection" className="sticky top-12 z-20 flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm shadow-sm">
      <span className="font-medium tabular-nums">{fmtInt(count)} selected</span>
      <span aria-hidden className="text-muted-foreground">·</span>
      {archived ? (
        <>
          {/* A disabled button gets no hover events, so the wrapper carries the title. */}
          <span title={empty ? EMPTY_STAYS_ARCHIVED : undefined}>
            <Button type="button" size="sm" variant="outline" disabled={busy || onlyEmpty} onClick={onUnarchive} className={cn("max-sm:h-11", FOCUS)}><ArchiveRestore aria-hidden />Unarchive</Button>
          </span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onForget} className={cn("max-sm:h-11", DANGER, FOCUS)}><Trash2 aria-hidden />Delete permanently</Button>
        </>
      ) : (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onArchive} className={cn("max-sm:h-11", FOCUS)}><Archive aria-hidden />Archive</Button>
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onClear} className={cn("max-sm:h-11", FOCUS)}>Clear</Button>
    </div>
  );
}

/** Toolbar switch between the normal and the archived view; the count covers the whole filtered range. Hidden when nothing is archived and the view is off. */
export function ArchivedToggle({ count, shown, onToggle }: { count: number; shown: boolean; onToggle: () => void }) {
  if (!count && !shown) return null;
  return (
    <button type="button" onClick={onToggle} aria-pressed={shown} title={shown ? "Back to active sessions" : "Show archived sessions"} className={cn("ml-2 rounded-sm underline underline-offset-2 hover:text-foreground", shown && "font-medium text-foreground", FOCUS)}>
      Archived ({fmtInt(count)})
    </button>
  );
}

/** "Archive empty sessions automatically" checkbox: reads the setting and its etag, PATCHes on change, reloads on 412. `onSaved` must bump `tick` so the setting and the list refetch. */
export function ArchiveSettings({ tick, onSaved }: { tick: number; onSaved: () => void }) {
  const { data } = useApi<SessionSettingsResponse>(SETTINGS_PATH, {}, tick);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!data) return null;
  const change = async (value: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await saveArchiveSetting(value, data.etag);
    } catch (err) {
      setError(archiveFailure(err).text);
    } finally {
      onSaved(); // bumps `tick`: success shows the new value, a 412 the current one, and the list refetches
      setBusy(false);
    }
  };
  return (
    <span className="ml-2 inline-flex flex-wrap items-center gap-x-2">
      <label className="inline-flex items-center gap-1.5 max-sm:min-h-11">
        <input type="checkbox" checked={data.archiveEmptySessions} disabled={busy} onChange={(e) => change(e.target.checked)} className={cn("size-4 accent-primary", FOCUS)} />
        Archive empty sessions automatically
      </label>
      {error && <span role="alert" className="text-tone-danger-fg">{error}</span>}
    </span>
  );
}
