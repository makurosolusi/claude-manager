import { useState } from "react";
import type { MdEntry } from "../../server/claude.types.ts";
import { FilePanel } from "@/components/claude.file.panel.tsx";
import { NewMdForm } from "@/components/claude.md.new.tsx";
import { MdRows } from "@/components/claude.skills.tsx";
import { Async, ClaudeNotice, Empty, Scroll, TABLE, TH } from "@/components/claude.ui.tsx";
import { newMdFile, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";

/** Commands tab: fetches `/commands` only; user and project commands can be edited, and "New command" writes a template. */
export function CommandsTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [open, setOpen] = useState<MdEntry | null>(null);
  const state = useClaude<MdEntry[]>("/commands", project, tick);
  const w = useClaudeWrite(reload);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      {!readOnly && <NewMdForm kind="command" hasProject={!!project} busy={w.pending !== null} onCreate={(scope, name) => void w.run("new", async () => { await newMdFile(project, "command", scope, name); return `Created command ${name}.`; })} />}
      <Async state={state} what="commands" reload={reload}>
        {(entries) => !entries.length ? <Empty>No commands yet. Add a .md file under .claude/commands.</Empty> : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
            <Scroll>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Command</th><th className={TH}>Source</th><th className={TH}>Description</th><th className={TH}><span className="sr-only">Open</span></th></tr></thead>
                <tbody className="divide-y"><MdRows entries={entries} selected={open?.id ?? null} readOnly={readOnly} onView={setOpen} /></tbody>
              </table>
            </Scroll>
            {open && <FilePanel key={open.id} project={project} id={open.id} name={open.name} readOnly={readOnly} allowEdit={open.editable} viaFile onClose={() => { setOpen(null); reload(); }} />}
          </div>
        )}
      </Async>
    </div>
  );
}
