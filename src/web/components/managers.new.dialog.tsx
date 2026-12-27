import { useState } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { ProjectsResponse } from "../../server/dashboard.types.ts";
import { failureOf, FailurePanel, type Failure } from "@/components/managers.failure.tsx";
import { Modal } from "@/components/managers.dialog.tsx";
import { managerHref, ManagerExistsInline } from "@/components/manager.exists.dialog.tsx";
import { cwdOf, NewManagerFields, type NewValues } from "@/components/managers.new.form.tsx";
import { NEW_SAY } from "@/components/managers.new.words.ts";
import { DivisionSelect } from "@/components/division.select.tsx";
import { RereadNote } from "@/components/reread.note.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { rememberDivision, startTarget, useDivision } from "@/lib/division.choice.ts";
import { startManager, stop } from "@/lib/managers.client.ts";

export const DEFAULT_AGENT = "manager";
const PROJECT_CHOICES = 30;

interface Props {
  open: boolean;
  onClose: () => void;
  managers: readonly ManagerRecord[];
  since: string;
  range: string;
  onStarted: (m: ManagerRecord) => void;
}

/** New manager: pick a project (or any folder), agent, optional first message. A pinned project continues its manager instead. */
export function NewManagerDialog(props: Props) {
  return (
    <Modal open={props.open} title={NEW_SAY().title} onClose={props.onClose}>
      <Body {...props} />
    </Modal>
  );
}

function Body({ onClose, managers, since, range, onStarted }: Props) {
  const { data, loading } = useApi<ProjectsResponse>("/api/projects", { since, range, page: 1, pageSize: PROJECT_CHOICES });
  const projects = (data?.items ?? []).filter((p) => p.kind !== "temp");
  const [v, setV] = useState<NewValues>({ choice: "", other: "", agent: DEFAULT_AGENT, prompt: "" });
  const [separate, setSeparate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<Failure | null>(null);

  const values = { ...v, choice: v.choice || projects[0]?.project || "__other__" };
  const cwd = cwdOf(values);
  const pinned = managers.find((m) => m.pinned && m.cwd === cwd);
  const div = useDivision(cwd);

  // Ticking "separate" is the owner's own choice of a second manager; otherwise a live one in the project is asked about first.
  const run = async (suspend: string | null, confirmNew = separate) => {
    setBusy(true);
    setFail(null);
    try {
      if (suspend) await stop(suspend);
      const m = await startManager({ cwd, ...startTarget(values.agent, div.value), ...(values.prompt.trim() ? { prompt: values.prompt.trim() } : {}), ...(separate ? { separate: true } : {}), ...(confirmNew ? { confirmNew: true } : {}) });
      if (div.value !== undefined) rememberDivision(cwd, div.value);
      onStarted(m);
      onClose();
    } catch (err) {
      setFail(failureOf(err));
    } finally {
      setBusy(false);
    }
  };

  const t = NEW_SAY();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(null); }} className="flex flex-col gap-4">
      {loading ? <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>
        : <NewManagerFields values={values} projects={projects} onChange={(p) => setV((s) => ({ ...s, ...p }))}
          division={div.value !== undefined ? <DivisionSelect choices={div.choices} value={div.value} onChange={div.set} disabled={busy} /> : undefined} />}
      {pinned && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={separate} onChange={(e) => setSeparate(e.target.checked)} className="size-4" />
          {t.separate}
        </label>
      )}
      {fail?.existing ? <ManagerExistsInline existing={fail.existing} busy={busy} onOpen={() => { onClose(); location.hash = managerHref(fail.existing!.id); }} onAnother={() => void run(null, true)} />
        : fail && <FailurePanel fail={fail} busy={busy} onSuspend={(id) => void run(id)} />}
      <div className="flex justify-end gap-2">
        <RereadNote show={div.waits} />
        <Button type="button" variant="outline" onClick={onClose} className="min-h-11 sm:min-h-0">{t.cancel}</Button>
        <Button type="submit" busy={busy && "run"} disabled={busy || cwd === "" || div.waits} className="min-h-11 sm:min-h-0">
          {busy ? t.working : pinned && !separate ? t.continuePinned : t.start}
        </Button>
      </div>
    </form>
  );
}
