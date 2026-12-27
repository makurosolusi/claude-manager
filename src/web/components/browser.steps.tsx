import { useState } from "react";
import type { StepRow } from "../../server/browser.steps.ts";
import { BrowserLightbox } from "@/components/browser.lightbox.tsx";
import { clock, Thumb, thumbUrl } from "@/components/browser.history.timeline.tsx";
import { isAnswer, placeLabel, stepLabel } from "@/lib/browser.labels.ts";
import { cn } from "@/lib/cn.ts";
import { stillsOf } from "@/lib/use.browser.steps.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    requests: (n: number) => `${n} failed ${n === 1 ? "request" : "requests"}`, errors: (n: number) => `${n} page ${n === 1 ? "error" : "errors"}`,
    ms: (n: number) => `${n} ms`, secs: (s: string) => `${s} s`, agentSteps: "Agent steps", pictures: "Pictures", openAfter: (verb: string, _label: string) => `Open the page after ${verb}`,
    loading: "Loading steps…", none: "No steps yet. They appear here as the agent works.", steps: "Steps", showAt: "Show the page at this step", on: (place: string) => `on ${place}`,
  },
  {
    requests: (n) => `${n} permintaan gagal`, errors: (n) => `${n} error halaman`,
    ms: (n) => `${n} ms`, secs: (s) => `${s.replace(".", ",")} dtk`, agentSteps: "Langkah agent", pictures: "Gambar", openAfter: (_verb, label) => `Buka halaman setelah: ${label}`,
    loading: "Memuat langkah…", none: "Belum ada langkah. Langkah muncul di sini selagi agent bekerja.", steps: "Langkah", showAt: "Tampilkan halaman pada langkah ini", on: (place) => `di ${place}`,
  },
);

/** Pictures in the strip above the list (the lightbox steps through all of them). */
const STRIP_MAX = 8;

/** A run of equal steps (same verb, page and result) as one entry with a count. */
export interface StepGroup { row: StepRow; count: number }

/** The rows as he reads them: an answer is calm, and after his No the refused retry, which says the same, is left out. */
function asRead(rows: readonly StepRow[]): StepRow[] {
  let saidNo = false;
  return rows.flatMap((row) => {
    if (row.verb === "gate") saidNo = row.result === "denied";
    else if (row.reason === "held") saidNo = false;
    else if (saidNo && row.reason === "owner-no") return [];
    return [isAnswer(row.verb) ? { ...row, result: "ok" as const } : row];
  });
}

/** Folds consecutive repeats (a retried click, a polled snapshot) into one entry; the entry keeps the newest row. */
export function collapseRows(rows: readonly StepRow[]): StepGroup[] {
  const out: StepGroup[] = [];
  for (const row of asRead(rows)) {
    const last = out[out.length - 1];
    if (last && last.row.verb === row.verb && last.row.target === row.target && last.row.result === row.result && last.row.reason === row.reason && !row.thumb && !last.row.thumb) out[out.length - 1] = { row, count: last.count + 1 };
    else out.push({ row, count: 1 });
  }
  return out;
}

const TINT = { error: "bg-tone-danger-bg/60", denied: "bg-tone-warning-bg/60", ok: "" } as const;

/** What a step took and what it saw, in a few words: "420 ms · 2 failed requests · 1 page error". */
export function stepFacts(r: Pick<StepRow, "ms" | "net" | "pageErr" | "reason">): string {
  const t = SAY();
  return [r.reason ?? null, r.ms === undefined ? null : r.ms >= 1000 ? t.secs((r.ms / 1000).toFixed(1)) : t.ms(r.ms), r.net ? t.requests(r.net) : null, r.pageErr ? t.errors(r.pageErr) : null].filter(Boolean).join(" · ");
}

export interface BrowserStepsProps {
  rows: readonly StepRow[];
  loading?: boolean;
  error?: string | null;
  /** A step's label pins that moment (its picture and details) instead of opening the picture large. */
  onPin?: (row: StepRow) => void;
  /** Position `n` of the pinned step. */
  pinned?: number | null;
}

/** The agent's steps, newest first, repeats folded, refused and failed steps tinted; a step with a picture opens it large, or pins it when `onPin` is given. */
export function BrowserSteps({ rows, loading, error, onPin, pinned }: BrowserStepsProps) {
  const [open, setOpen] = useState<number | null>(null);
  const stills = stillsOf(rows);
  const groups = collapseRows(rows).reverse();
  const show = (r: StepRow) => { const i = stills.findIndex((s) => s.n === r.n); if (i >= 0) setOpen(i); };
  const t = SAY();
  return (
    <section aria-label={t.agentSteps} className="flex min-h-0 flex-col">
      {stills.length > 0 && (
        <ul aria-label={t.pictures} className="flex flex-none gap-1.5 overflow-x-auto border-b px-2 py-1.5">
          {stills.slice(-STRIP_MAX).map((r) => (
            <li key={r.n} className="flex-none"><button type="button" onClick={() => show(r)} aria-label={t.openAfter(r.verb, stepLabel(r))} className="focus-ring rounded"><Thumb url={thumbUrl(r.session, r.thumb!)} alt="" /></button></li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="px-3 py-2 text-xs text-tone-danger-fg">{error}</p>}
      {rows.length === 0 && !error && <p className="px-3 py-2 text-xs text-muted-foreground">{loading ? t.loading : t.none}</p>}
      <ol aria-label={t.steps} className="min-h-0 flex-1 space-y-1 overflow-y-auto">
        {groups.map(({ row, count }) => {
          const place = placeLabel(row.to || row.target);
          return (
            <li key={row.n} data-result={row.result} className={cn("flex items-baseline gap-2 px-3 py-1 text-xs", TINT[row.result], pinned === row.n && "ring-2 ring-inset ring-ring")}>
              <time dateTime={new Date(row.ts).toISOString()} className="flex-none font-mono text-muted-foreground">{clock(row.ts)}</time>
              <button type="button" disabled={!onPin && !row.thumb} aria-pressed={onPin ? pinned === row.n : undefined} title={onPin ? t.showAt : undefined} onClick={() => (onPin ? onPin(row) : show(row))} className="focus-ring min-w-0 shrink truncate rounded text-left font-medium enabled:underline">{stepLabel(row)}</button>
              {count > 1 && <span className="flex-none rounded bg-muted px-1 tabular-nums">×{count}</span>}
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={place}>{place && t.on(place)}</span>
              <span className="flex-none text-muted-foreground">{stepFacts({ ms: row.ms, net: row.net, pageErr: row.pageErr })}</span>
            </li>
          );
        })}
      </ol>
      {open !== null && <BrowserLightbox stills={stills} at={open} onStep={setOpen} onClose={() => setOpen(null)} />}
    </section>
  );
}
