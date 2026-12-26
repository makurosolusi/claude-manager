import { useState } from "react";
import type { MdEntry } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { MdEditor } from "@/components/claude.md.editor.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Async, Empty, TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useClaude } from "@/lib/claude.api.ts";
import { switchAction } from "@/lib/md.guard.ts";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";

const KIB = 1024;
/** "512 B" or "1.5 KB". */
export const fmtBytes = (n: number): string => (n < KIB ? `${n} B` : `${(n / KIB).toFixed(1)} KB`);

/** "12 lines · 512 B"; the line count is left out when the server sent none (missing or too large). */
export const sizeText = (e: Pick<MdEntry, "lines" | "bytes">): string => (e.lines > 0 ? `${e.lines} ${e.lines === 1 ? "line" : "lines"} · ${fmtBytes(e.bytes)}` : fmtBytes(e.bytes));

/** Static indent classes per import depth (Tailwind must see the full names); deeper imports stay at the last step. */
const INDENT = ["pl-0", "pl-4", "pl-8", "pl-12", "pl-16"];
export const indentOf = (depth: number | undefined): string => INDENT[Math.min(depth ?? 0, INDENT.length - 1)]!;

/** Plain-language text per server flag; an unknown flag is left out rather than shown as a raw token. */
const FLAG_LABEL: Record<string, string> = {
  missing: "Not created yet", "too-large": "Too large to open", secret: "Contains secrets, hidden", "outside-project": "Outside this project",
  changed: "Changed while reading, reload to try again", unreadable: "Can't be read, check its file permissions", unchecked: "Can't be checked, open it in your editor",
};
/** "Not created yet · Outside this project"; empty when no flag has a label. */
export const flagsText = (flags: string[]): string => flags.map((f) => FLAG_LABEL[f]).filter(Boolean).join(" · ");

/** Files in load order; imports indent by depth. Edit appears only on rows the server marked editable. Hook-free. */
export function MemoryList({ entries, readOnly, selected, onOpen }: { entries: MdEntry[]; readOnly: boolean; selected: string | null; onOpen: (e: MdEntry) => void }) {
  return (
    <ol className="flex flex-col gap-1 rounded-md bg-foreground/[0.04]">
      {entries.map((e) => (
        <li key={e.id} aria-current={selected === e.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 hover:bg-foreground/[0.04] aria-[current=true]:bg-tone-info-bg ${indentOf(e.depth)}`}>
          <div className="flex min-w-32 flex-1 basis-40 flex-col gap-0.5">
            <span className="truncate text-sm font-medium" title={e.name}>{e.name}</span>
            <code className="truncate text-xs text-muted-foreground" title={e.path_display}>{e.path_display}</code>
          </div>
          <SourceBadge scope={e.scope} />
          <span className="text-xs tabular-nums text-muted-foreground">{sizeText(e)}</span>
          {flagsText(e.flags) && <span className="text-xs text-muted-foreground">{flagsText(e.flags)}</span>}
          <Button size="xs" variant="outline" onClick={() => onOpen(e)} className={TAP}>{e.editable && !readOnly ? "Edit" : "View"}</Button>
        </li>
      ))}
    </ol>
  );
}

/** CLAUDE.md tab: fetches `/memory` only. Every file can be viewed; the editor offers a textarea only for editable ones. Leaving unsaved edits asks first. */
export function MemoryTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<MdEntry | null>(null);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<{ to: MdEntry | null } | null>(null);
  const { pending, confirmDiscard, keepEditing } = useDirtyGuard(dirty);
  const go = (to: MdEntry | null) => { setOpen(to); if (!to) setTick((t) => t + 1); };
  const request = (to: MdEntry | null) => (to && switchAction(dirty, open?.id ?? null, to.id) === "open") || (!to && !dirty) ? go(to) : setAsking({ to });
  const state = useClaude<MdEntry[]>("/memory", project, tick);
  return (
    <Async state={state} what="CLAUDE.md files" reload={() => setTick((t) => t + 1)}>
      {(entries) => !entries.length ? <Empty>No CLAUDE.md files yet. Create one in your project or in ~/.claude, and it shows up here.</Empty> : (
        <div className={`grid gap-4 ${open ? "min-[1025px]:grid-cols-[minmax(18rem,26rem)_minmax(0,1fr)]" : ""}`}>
          <MemoryList entries={entries} readOnly={readOnly} selected={open?.id ?? null} onOpen={request} />
          {open && <MdEditor key={open.id} project={project} id={open.id} name={open.name} readOnly={readOnly} allowEdit={open.editable} viaFile={open.kind === "rule"} onDirty={setDirty} onClose={() => request(null)} />}
          <ConfirmDialog open={asking !== null} title="Discard unsaved changes?" body="Your edits haven't been saved and will be lost." confirmLabel="Discard" cancelLabel="Keep editing" destructive onConfirm={() => { const to = asking?.to ?? null; setAsking(null); go(to); }} onCancel={() => setAsking(null)} />
          <ConfirmDialog open={pending !== null} title="Discard unsaved changes?" body="Your edits haven't been saved and will be lost." confirmLabel="Discard" cancelLabel="Keep editing" destructive onConfirm={confirmDiscard} onCancel={keepEditing} />
        </div>
      )}
    </Async>
  );
}
