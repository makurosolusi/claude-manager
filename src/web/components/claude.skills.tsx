import { useState, type ReactNode } from "react";
import type { MdEntry } from "../../server/claude.types.ts";
import { FilePanel } from "@/components/claude.file.panel.tsx";
import { NewMdForm } from "@/components/claude.md.new.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Async, ClaudeNotice, Empty, Scroll, Switch, TABLE, TAP, TD, TH } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { newMdFile, setSkill, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";

export const PLUGIN_MANAGED = "managed by plugin";

/** Skills and commands share this row shape: name, source, description, flags and a View (or Edit, when editable) button. */
export function MdRows({ entries, selected, readOnly = true, onView, children }: {
  entries: MdEntry[]; selected: string | null; readOnly?: boolean; onView: (e: MdEntry) => void; children?: (e: MdEntry) => ReactNode;
}) {
  return (
    <>
      {entries.map((e) => (
        <tr key={e.id} aria-selected={selected === e.id}>
          <td className={`${TD} font-mono text-xs break-all`}>{e.name}</td>
          <td className={TD}><SourceBadge scope={e.scope} />{e.plugin && <span className="ml-1.5 text-xs text-muted-foreground">{e.plugin}</span>}</td>
          <td className={`${TD} max-w-64 text-xs text-muted-foreground`}>{e.description ?? ""}{e.flags.length > 0 && <span className="ml-1 text-fg-subtle">{e.flags.join(" · ")}</span>}</td>
          {children && <td className={TD}>{children(e)}</td>}
          <td className={TD}><Button size="xs" variant="outline" onClick={() => onView(e)} className={TAP}>{e.editable && !readOnly ? "Edit" : "View"}</Button></td>
        </tr>
      ))}
    </>
  );
}

/** On/Off switch for user and project skills; plugin skills say who manages them. Read-only mode shows state as text. */
export function SkillState({ e, readOnly, busy, onToggle }: { e: MdEntry; readOnly: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  const on = e.override !== "off";
  if (e.scope === "plugin") return <span className="text-xs text-muted-foreground">{PLUGIN_MANAGED}</span>;
  if (readOnly) return <span className="text-xs text-muted-foreground">{e.override ?? "on"}</span>;
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <Switch on={on} label={`${e.name} ${on ? "on" : "off"}`} busy={busy} onToggle={() => onToggle(!on)} />
      {e.override && e.override !== "on" && e.override !== "off" ? e.override : on ? "On" : "Off"}
    </span>
  );
}

/** Skills tab: fetches `/skills` only; the switch writes `skillOverrides` through PUT /skills/override. */
export function SkillsTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [open, setOpen] = useState<MdEntry | null>(null);
  const state = useClaude<MdEntry[]>("/skills", project, tick);
  const w = useClaudeWrite(reload);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      {!readOnly && <NewMdForm kind="skill" hasProject={!!project} busy={w.pending !== null} onCreate={(scope, name) => void w.run("new", async () => { await newMdFile(project, "skill", scope, name); return `Created skill ${name}.`; })} />}
      <Async state={state} what="skills" reload={reload}>
        {(entries) => !entries.length ? <Empty>No skills yet. Add a folder with a SKILL.md under .claude/skills.</Empty> : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
            <Scroll>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Name</th><th className={TH}>Source</th><th className={TH}>Description</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Open</span></th></tr></thead>
                <tbody className="divide-y">
                  <MdRows entries={entries} selected={open?.id ?? null} readOnly={readOnly} onView={setOpen}>
                    {(e) => <SkillState e={e} readOnly={readOnly} busy={w.pending !== null} onToggle={(on) => void w.run(e.name, async () => { await setSkill(project, e.name, on); })} />}
                  </MdRows>
                </tbody>
              </table>
            </Scroll>
            {open && <FilePanel key={open.id} project={project} id={open.id} name={open.name} readOnly={readOnly} allowEdit={open.editable} viaFile onClose={() => { setOpen(null); reload(); }} />}
          </div>
        )}
      </Async>
    </div>
  );
}
