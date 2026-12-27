import { useId, useState } from "react";
import { Play } from "lucide-react";
import type { ProjectsResponse } from "../../server/dashboard.types.ts";
import { Field, Modal } from "@/components/managers.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { RereadNote } from "@/components/reread.note.tsx";
import { rereading, useApi } from "@/lib/api.client.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
import { managerHref, ManagerExistsInline } from "@/components/manager.exists.dialog.tsx";
import { ManagersApiError, startManager, whyOf } from "@/lib/managers.client.ts";
import { MANAGER_EXISTS, type ExistingManager } from "../../managers/manager.live.ts";

const PROJECT_CHOICES = 30;

interface Props {
  /** Agent file the division's manager runs as (`manager` or `<id>-manager`). */
  agent: string;
  divisionName: string;
  /** Project folders that default to this division; the first one prefills the folder. */
  projects: readonly string[];
}

/** "Start manager" for one division: a dialog asks for the project folder, then the manager starts as the division's agent and opens. */
export function DivisionStart(p: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}><Play aria-hidden />{DIV_SAY().startManager}</Button>
      <StartManagerDialog {...p} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** The Start manager dialog on its own, for callers that open it from a menu. */
export function StartManagerDialog({ agent, divisionName, projects, open, onClose }: Props & { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} title={DIV_SAY().startTitle(divisionName)} onClose={onClose}>
      <StartForm agent={agent} projects={projects} onClose={onClose} />
    </Modal>
  );
}

function StartForm({ agent, projects, onClose }: { agent: string; projects: readonly string[]; onClose: () => void }) {
  const list = useId();
  const recent = useApi<ProjectsResponse>("/api/projects", { page: 1, pageSize: PROJECT_CHOICES });
  const others = (recent.data?.items ?? []).filter((p) => p.kind !== "temp" && !projects.includes(p.project)).map((p) => p.project);
  const [cwd, setCwd] = useState(projects[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<ExistingManager | null>(null);

  const waits = rereading(recent);

  async function start(confirmNew = false) {
    if (waits) return;
    setBusy(true);
    setError(null);
    setExisting(null);
    try {
      const m = await startManager({ cwd: cwd.trim(), agent, ...(confirmNew ? { confirmNew: true } : {}) });
      location.hash = managerHref(m.id);
    } catch (err) {
      const live = err instanceof ManagersApiError && err.code === MANAGER_EXISTS ? err.existing : undefined;
      if (live) setExisting(live);
      else setError(whyOf(err));
      setBusy(false);
    }
  }

  const say = DIV_SAY();
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void start(); }}>
      <Field label={say.projectFolder} hint={say.worksHere}>
        <Input value={cwd} list={list} required autoFocus spellCheck={false} placeholder={say.projectPlaceholder}onChange={(e) => setCwd(e.target.value)} />
      </Field>
      <datalist id={list}>{[...projects, ...others].map((p) => <option key={p} value={p} />)}</datalist>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {existing && <ManagerExistsInline existing={existing} busy={busy} onOpen={() => { onClose(); location.hash = managerHref(existing.id); }} onAnother={() => void start(true)} />}
      <div className="flex justify-end gap-2">
        <RereadNote show={waits} />
        <Button type="button" variant="outline" onClick={onClose}>{say.cancel}</Button>
        <Button type="submit" busy={busy && "run"} disabled={busy || !cwd.trim() || waits}>{busy ? say.starting : say.start}</Button>
      </div>
    </form>
  );
}
