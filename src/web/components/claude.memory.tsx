import { useState } from "react";
import type { MdEntry } from "../../server/claude.types.ts";
import { FilePanel } from "@/components/claude.file.panel.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Async, Empty, TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useClaude } from "@/lib/claude.api.ts";

const KIB = 1024;
/** "512 B" or "1.5 KB". */
export const fmtBytes = (n: number): string => (n < KIB ? `${n} B` : `${(n / KIB).toFixed(1)} KB`);

/** "12 lines · 512 B"; the line count is left out when the server sent none (missing or too large). */
export const sizeText = (e: Pick<MdEntry, "lines" | "bytes">): string => (e.lines > 0 ? `${e.lines} ${e.lines === 1 ? "line" : "lines"} · ${fmtBytes(e.bytes)}` : fmtBytes(e.bytes));

/** Static indent classes per import depth (Tailwind must see the full names); deeper imports stay at the last step. */
const INDENT = ["pl-0", "pl-4", "pl-8", "pl-12", "pl-16"];
export const indentOf = (depth: number | undefined): string => INDENT[Math.min(depth ?? 0, INDENT.length - 1)]!;

/** Files in load order; imports indent by depth. Edit appears only on rows the server marked editable. Hook-free. */
export function MemoryList({ entries, readOnly, selected, onOpen }: { entries: MdEntry[]; readOnly: boolean; selected: string | null; onOpen: (e: MdEntry) => void }) {
  return (
    <ol className="divide-y rounded-md border">
      {entries.map((e) => (
        <li key={e.id} aria-current={selected === e.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 ${indentOf(e.depth)}`}>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-medium break-all">{e.name}</span>
            <code className="text-xs break-all text-muted-foreground">{e.path_display}</code>
          </div>
          <SourceBadge scope={e.scope} />
          <span className="text-xs tabular-nums text-muted-foreground">{sizeText(e)}</span>
          {e.flags.length > 0 && <span className="text-xs text-muted-foreground">{e.flags.join(" · ")}</span>}
          <Button size="xs" variant="outline" onClick={() => onOpen(e)} className={TAP}>{e.editable && !readOnly ? "Edit" : "View"}</Button>
        </li>
      ))}
    </ol>
  );
}

/** CLAUDE.md tab: fetches `/memory` only. Every file can be viewed; the panel offers a textarea only for editable ones. */
export function MemoryTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<MdEntry | null>(null);
  const state = useClaude<MdEntry[]>("/memory", project, tick);
  return (
    <Async state={state} what="CLAUDE.md files" reload={() => setTick((t) => t + 1)}>
      {(entries) => !entries.length ? <Empty>No CLAUDE.md files yet. Create one in your project or in ~/.claude, and it shows up here.</Empty> : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
          <MemoryList entries={entries} readOnly={readOnly} selected={open?.id ?? null} onOpen={setOpen} />
          {open && <FilePanel key={open.id} project={project} id={open.id} name={open.name} readOnly={readOnly} allowEdit={open.editable} viaFile={open.kind === "rule"} onClose={() => { setOpen(null); setTick((t) => t + 1); }} />}
        </div>
      )}
    </Async>
  );
}
