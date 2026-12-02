import { useState } from "react";
import { X } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { changeProjects, type DivisionWrite } from "@/lib/divisions.client.ts";

interface Props {
  division: DivisionView;
  /** Managers running as this division's agent; undefined when the managers list could not be read. */
  running: number | undefined;
  write: boolean;
  busy: boolean;
  onWrite: DivisionWrite;
}

const Stat = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex min-w-0 flex-col gap-1"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm">{children}</dd></div>
);

/** Team size, running managers and the projects whose new managers start in this division (set or remove one here). */
export function DivisionOverview({ division: d, running, write, busy, onWrite }: Props) {
  const [adding, setAdding] = useState(false);
  const [folder, setFolder] = useState("");
  const add = async () => {
    const path = folder.trim();
    if (await onWrite((etag) => changeProjects(d.id, { add: path }, etag), () => ({ tone: "success", text: `New managers in ${path} now start in ${d.name}.` }))) {
      setFolder("");
      setAdding(false);
    }
  };
  const remove = (path: string) => void onWrite((etag) => changeProjects(d.id, { remove: path }, etag), () => ({ tone: "success", text: `${path} no longer defaults to ${d.name}.` }));
  return (
    <Panel title="Overview">
      <dl className="grid gap-4 sm:grid-cols-[auto_auto_minmax(0,1fr)] sm:gap-8">
        <Stat label="Agents">{d.roster.length}</Stat>
        {running !== undefined && <Stat label="Managers running"><a href="#/managers" className="underline-offset-4 hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{running}</a></Stat>}
        <Stat label="Default for">
          {d.projects.length === 0 ? <span className="text-muted-foreground">No projects</span> : (
            <ul className="flex flex-wrap gap-1.5">
              {d.projects.map((p) => (
                <li key={p} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted py-0.5 pr-1 pl-2.5 font-mono text-xs">
                  <span className="truncate" title={p}>{p}</span>
                  {write && <Button size="icon-xs" variant="ghost" className="max-sm:size-11" disabled={busy} aria-label={`Stop defaulting ${p} to ${d.name}`} onClick={() => remove(p)}><X aria-hidden /></Button>}
                </li>
              ))}
            </ul>
          )}
        </Stat>
      </dl>
      {write && (adding ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1 text-sm"><span className="font-medium">Project folder</span>
            <Input value={folder} required autoFocus spellCheck={false} placeholder="/path/to/project" onChange={(e) => setFolder(e.target.value)} />
          </label>
          <Button type="submit" disabled={busy || !folder.trim()}>Set as default</Button>
          <Button type="button" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
        </form>
      ) : <Button size="sm" variant="outline" className="self-start" onClick={() => setAdding(true)}>Set as default for a project</Button>)}
    </Panel>
  );
}
