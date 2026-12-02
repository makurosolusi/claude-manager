import { useId, useState } from "react";
import { FolderGit2, Plus } from "lucide-react";
import type { ProjectsResponse } from "../../server/dashboard.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionMenu } from "@/components/division.controls.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useApi } from "@/lib/api.client.ts";
import { addProject, removeProject, type DivisionWrite } from "@/lib/divisions.client.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Recent projects offered in the folder field. */
const RECENT = 30;

interface Props {
  division: DivisionView;
  editable: boolean;
  busy: boolean;
  onWrite: DivisionWrite;
}

/** Explains what a project default does: plain `claude` there opens this division's manager; a running session switches on /restart. */
export const projectsNote = (name: string) =>
  `Plain claude in these folders opens ${name}'s manager. A session already running there switches when you type /restart in it (not if it was started with --agent).`;

/** Projects tab: folders that default to this division, each removable (asks first), plus "Add project" with recent folders offered. */
export function DivisionProjects({ division: d, editable, busy, onWrite }: Props) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = async () => {
    await removeProject(onWrite, d, removing!);
    setRemoving(null);
  };
  const addButton = editable && !adding && <Button size="sm" className="max-sm:min-h-11" disabled={busy} onClick={() => setAdding(true)}><Plus aria-hidden />Add project</Button>;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-muted-foreground">{projectsNote(d.name)}</p>
      {adding && <AddProject division={d} busy={busy} onWrite={onWrite} onDone={() => setAdding(false)} />}
      <Panel title="Projects using this division" count={d.projects.length} action={addButton || undefined}>
        {d.projects.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center text-sm text-muted-foreground">
            <FolderGit2 aria-hidden className="size-8" />
            <p><span className="block font-medium text-foreground">No project uses {d.name} yet</span>Add a project folder so new managers there start in this division.</p>
          </div>
        ) : (
          <ul className="flex flex-col">
            {d.projects.map((p) => (
              <li key={p} className="flex min-h-11 items-center gap-3 border-b py-1.5 last:border-b-0">
                <FolderGit2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{fmtProject(p)}</span>
                  <code title={p} className="truncate font-mono text-xs text-muted-foreground">{p}</code>
                </span>
                <DivisionMenu name={fmtProject(p)} items={[
                  { id: "sessions", label: "Open sessions", href: hashHref("/sessions", { project: p }) },
                  ...(editable ? [{ id: "remove", label: "Remove from division", onSelect: () => setRemoving(p), destructive: true }] : []),
                ]} />
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <ConfirmDialog
        open={removing !== null} destructive busy={busy} title={removing ? `Stop using ${d.name} in ${fmtProject(removing)}?` : ""} confirmLabel="Remove"
        body={`New managers in ${removing ?? ""} start in Default again. Running sessions there are not changed until they restart.`}
        onCancel={() => setRemoving(null)} onConfirm={() => void remove()}
      />
    </div>
  );
}

function AddProject({ division: d, busy, onWrite, onDone }: Omit<Props, "editable"> & { onDone: () => void }) {
  const list = useId();
  const field = useId();
  const recent = useApi<ProjectsResponse>("/api/projects", { page: 1, pageSize: RECENT });
  const offered = (recent.data?.items ?? []).filter((p) => p.kind !== "temp" && !d.projects.includes(p.project)).map((p) => p.project);
  const [folder, setFolder] = useState("");
  const path = folder.trim();
  const error = path && !path.startsWith("/") ? "Give the full folder path, starting with /." : d.projects.includes(path.replace(/\/+$/, "")) ? `${d.name} is already the default there.` : null;
  const add = async () => { if (await addProject(onWrite, d, path)) onDone(); };
  return (
    <form className="flex flex-col gap-2 rounded-lg border bg-card p-4" onSubmit={(e) => { e.preventDefault(); if (!error) void add(); }}>
      <label htmlFor={field} className="text-sm font-medium">Project folder</label>
      <div className="flex flex-wrap items-start gap-2">
        <Input id={field} list={list} value={folder} required autoFocus spellCheck={false} placeholder="/path/to/project" aria-invalid={!!error} aria-describedby={`${field}-hint`}
          className="min-w-0 flex-1 basis-60 font-mono" onChange={(e) => setFolder(e.target.value)} />
        <datalist id={list}>{offered.map((p) => <option key={p} value={p} />)}</datalist>
        <Button type="submit" className="max-sm:min-h-11" disabled={busy || !path || !!error}>Add project</Button>
        <Button type="button" variant="ghost" className="max-sm:min-h-11" onClick={onDone}>Cancel</Button>
      </div>
      <p id={`${field}-hint`} className={error ? "text-xs text-tone-danger-fg" : "text-xs text-muted-foreground"}>{error ?? (offered.length ? "Pick a recent project or type a folder." : "Type the folder of a project.")}</p>
    </form>
  );
}
