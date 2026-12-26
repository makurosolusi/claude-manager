import { useState } from "react";
import type { MdEntry } from "../../server/claude.types.ts";
import { ClaudeList } from "@/components/claude.list.tsx";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { MdDialog } from "@/components/claude.md.dialog.tsx";
import { MD_CHIPS, filterMd, groupMd, mdItem, NO_MATCHES } from "@/components/claude.md.rows.tsx";
import { NewMdForm } from "@/components/claude.md.new.tsx";
import { Async, ClaudeNotice, Empty } from "@/components/claude.ui.tsx";
import { newMdFile, setSkill, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";

type Kind = "skill" | "command";
const COPY = {
  skill: { tab: "skills", path: "/skills", what: "skills", search: "Search skills", empty: "No skills yet.", next: "Use New skill to create one.", nextRo: "Add a folder with a SKILL.md under ~/.claude/skills." },
  command: { tab: "commands", path: "/commands", what: "commands", search: "Search commands", empty: "No commands yet.", next: "Use New command to create one.", nextRo: "Add a .md file under ~/.claude/commands." },
} as const;

/** The empty line of a tab, with the next step: "New <kind>" for writers, the folder to add to for viewers. */
export const emptyText = (kind: Kind, readOnly: boolean): string => `${COPY[kind].empty} ${readOnly ? COPY[kind].nextRo : COPY[kind].next}`;

/** Own entries as one list, then each plugin's entries folded under "From <plugin> (N)". Hook-free. */
export function MdGroups({ label, entries, ctx }: { label: string; entries: MdEntry[]; ctx: Parameters<typeof mdItem>[1] }) {
  const { own, plugins } = groupMd(entries);
  if (!own.length && !plugins.length) return <Empty>{NO_MATCHES}</Empty>;
  return (
    <div className="flex flex-col gap-3">
      {own.length > 0 && <ClaudeList label={label} items={own.map((e) => mdItem(e, ctx))} />}
      {plugins.map(([plugin, rows]) => (
        <details key={plugin} className="min-w-0 rounded-md bg-foreground/[0.04] p-3">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium break-words md:min-h-0">From the {plugin} plugin ({rows.length})</summary>
          <div className="mt-2"><ClaudeList heading="h4" label={`${label} from ${plugin}`} items={rows.map((e) => mdItem(e, ctx))} /></div>
        </details>
      ))}
    </div>
  );
}

/**
 * Skills or Commands tab: search, source chips, one full-width list, and a dialog to view or edit a file.
 * Fetches only its own list; the skill switch writes `skillOverrides` through PUT /skills/override.
 */
export function MdTab({ kind, project, readOnly, q = "" }: { kind: Kind; project: string | undefined; readOnly: boolean; q?: string }) {
  const c = COPY[kind];
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [source, setSource] = useState<string | null>(null);
  const [open, setOpen] = useState<MdEntry | null>(null);
  const state = useClaude<MdEntry[]>(c.path, project, tick);
  const w = useClaudeWrite(reload);
  const toggle = kind === "skill" ? (e: MdEntry, on: boolean) => void w.run(e.name, async () => { await setSkill(project, e.name, on); }) : undefined;
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <ClaudeListToolbar tab={c.tab} project={project} q={q} placeholder={c.search} chips={MD_CHIPS} source={source} onSource={setSource} />
        {!readOnly && <NewMdForm kind={kind} hasProject={!!project} busy={w.pending !== null} onCreate={(scope, name) => void w.run("new", async () => { await newMdFile(project, kind, scope, name); return `Created ${kind} ${name}.`; })} />}
      </div>
      <Async state={state} what={c.what} reload={reload}>
        {(entries) => {
          if (!entries.length) return <Empty>{emptyText(kind, readOnly)}</Empty>;
          const ctx = { readOnly, busy: w.pending !== null, onOpen: setOpen, onToggle: toggle };
          return <MdGroups label={c.what} entries={filterMd(entries, q, source)} ctx={ctx} />;
        }}
      </Async>
      <MdDialog entry={open} project={project} readOnly={readOnly} onClose={() => { setOpen(null); reload(); }} />
    </div>
  );
}
