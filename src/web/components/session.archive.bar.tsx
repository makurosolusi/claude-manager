import { Archive, ArchiveRestore, Download, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { EMPTY_STAYS_ARCHIVED } from "@/lib/sessions.archive.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const DANGER = "border-tone-danger-border text-tone-danger-fg hover:bg-tone-danger-bg/70";

interface BulkBarProps { count: number; archived: boolean; busy: boolean; onArchive: () => void; onUnarchive: () => void; onForget: () => void; onClear: () => void; /** Saves the picked rows as CSV; absent = no Export button. */ onExport?: () => void; /** Picked rows the empty rule keeps archived; Unarchive is disabled when all are. */ empty?: number }

/** Sticky bar shown while sessions are selected: Archive (normal view) or Unarchive + Delete permanently (archived view), Export CSV and Clear. */
export function SessionBulkBar({ count, archived, busy, onArchive, onUnarchive, onForget, onClear, onExport, empty = 0 }: BulkBarProps) {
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
      {onExport && <Button type="button" size="sm" variant="outline" onClick={onExport} className={cn("max-sm:h-11", FOCUS)}><Download aria-hidden />Export CSV</Button>}
      <Button type="button" size="sm" variant="ghost" onClick={onClear} className={cn("max-sm:h-11", FOCUS)}>Clear</Button>
    </div>
  );
}
