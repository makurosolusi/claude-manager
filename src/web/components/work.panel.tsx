import { useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { WorkStep, WorkStepsResponse } from "../../work/work.types.ts";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { mergeFirstPage } from "@/lib/activity.feed.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { fetchSteps, stepLabel, type WorkRowItem } from "@/lib/work.client.ts";
import { COULDNT } from "@/lib/workspace.dock.read.ts";

const SAY = words(
  { title: "Steps", loading: "Loading…", more: "Show more", retry: "Try again", failed: "Failed", none: "No tools were used.", load: "load the steps" },
  { title: "Langkah", loading: "Memuat…", more: "Tampilkan lebih banyak", retry: "Coba lagi", failed: "Gagal", none: "Tidak ada tool yang dipakai.", load: "memuat langkah" },
);

export function StepList({ steps }: { steps: readonly WorkStep[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {steps.map((s) => (
        <li key={s.id} className="flex flex-col gap-0.5 py-2 text-sm">
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-medium">{stepLabel(s)}</span>
            {s.failed && <span className="text-xs text-tone-danger-fg">{SAY().failed}</span>}
            <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={s.at} clock /></span>
          </span>
          {s.target && <span className="break-all text-xs text-muted-foreground">{s.target}</span>}
          {s.command && <code className="whitespace-pre-wrap break-all text-xs">{s.command}</code>}
        </li>
      ))}
    </ul>
  );
}

/** The loaded steps of one row; a refresh (`tick`) puts new ones on top and keeps the older pages. */
function Steps({ row, tick }: { row: WorkRowItem; tick: number }) {
  const [page, setPage] = useState<WorkStepsResponse>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const live = useRef(true);

  const load = async (before?: string) => {
    setBusy(true);
    try {
      const got = await fetchSteps(row, before);
      if (!live.current) return;
      setPage((old) => {
        if (!old) return got;
        const steps = before ? [...old.steps, ...got.steps] : mergeFirstPage(old.steps, got.steps, (s) => s.id);
        return { steps, next: before ? got.next : old.next };
      });
      setError(undefined);
    } catch (e) {
      if (live.current) setError(COULDNT()(SAY().load, (e as Error).message));
    } finally {
      if (live.current) setBusy(false);
    }
  };
  useEffect(() => {
    live.current = true;
    void load();
    return () => { live.current = false; };
  }, [tick, retry]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 sm:px-6">
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-tone-danger-fg">{error}</span>
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => setRetry((n) => n + 1)}>{SAY().retry}</Button>
        </div>
      )}
      {!page && !error && <p role="status" className="text-sm text-muted-foreground">{SAY().loading}</p>}
      {page && (page.steps.length ? <StepList steps={page.steps} /> : <p className="text-sm text-muted-foreground">{SAY().none}</p>)}
      {page?.next && (
        <div><Button variant="outline" size="sm" className="max-sm:min-h-11" busy={busy && "look"} disabled={busy} onClick={() => void load(page.next)}>{busy ? SAY().loading : SAY().more}</Button></div>
      )}
    </div>
  );
}

/** Side panel with the steps of the clicked row. */
export function WorkPanel({ row, tick, onClose }: { row: WorkRowItem | undefined; tick: number; onClose: () => void }) {
  return (
    <SidePanel open={!!row} title={row?.title || SAY().title} description={row && <RelativeTime iso={row.at} clock />} onClose={onClose}>
      {row && <Steps key={row.id} row={row} tick={tick} />}
    </SidePanel>
  );
}
