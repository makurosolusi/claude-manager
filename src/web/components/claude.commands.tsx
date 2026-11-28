import { useState } from "react";
import type { MdEntry } from "../../server/claude.types.ts";
import { FilePanel } from "@/components/claude.file.panel.tsx";
import { MdRows } from "@/components/claude.skills.tsx";
import { Async, Empty, Scroll, TABLE, TH } from "@/components/claude.ui.tsx";
import { useClaude } from "@/lib/claude.api.ts";

/** Commands tab: fetches `/commands` only; list and view, nothing to edit in phase 1. */
export function CommandsTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<MdEntry | null>(null);
  const state = useClaude<MdEntry[]>("/commands", project, tick);
  return (
    <Async state={state} what="commands" reload={() => setTick((t) => t + 1)}>
      {(entries) => !entries.length ? <Empty>No commands found.</Empty> : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <Scroll>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Command</th><th className={TH}>Source</th><th className={TH}>Description</th><th className={TH}><span className="sr-only">Open</span></th></tr></thead>
              <tbody className="divide-y"><MdRows entries={entries} selected={open?.id ?? null} onView={setOpen} /></tbody>
            </table>
          </Scroll>
          {open && <FilePanel key={open.id} project={project} id={open.id} name={open.name} readOnly={readOnly} onClose={() => setOpen(null)} />}
        </div>
      )}
    </Async>
  );
}
