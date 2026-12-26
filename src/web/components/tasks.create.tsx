import { useState, type FormEvent } from "react";
import { EmptyState } from "@/components/empty.state.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { createDoc, createTask, whyFailed } from "@/lib/tasks.client.ts";
import { DEFAULT_PRIORITY, TASK_BODY_MAX, TASK_TITLE_MAX, type TaskPriority } from "../../tasks/tasks.types.ts";
import { priorityLabel } from "@/lib/tasks.view.ts";
import { words } from "../../lang/lang.ts";

export interface ManagerChoice { id: string; label: string }
const FIELD = "h-9 w-full rounded-md border bg-background px-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40 max-sm:min-h-11";
const PRIORITIES: TaskPriority[] = [0, 1, 2, 3];
type CreateKind = "task" | "research" | "plan";
const KINDS: readonly CreateKind[] = ["task", "research", "plan"];

const SAY = words(
  {
    title: { task: "New task", research: "New research", plan: "New plan" }, create: { task: "Create task", research: "Create research", plan: "Create plan" },
    option: { task: "Task", research: "Research (a question to investigate)", plan: "Plan (steps that become tasks)" },
    help: {
      task: "The manager gets it as a note and plans it. It is not an order to push or deploy.",
      research: "Creates docs/research/<name>.md in this project; the manager fills in the findings.",
      plan: "Creates docs/plans/<name>.md in this project; each step you add becomes a task.",
    },
    project: "Project", kind: "Kind", question: "Question", name: "Title", details: "Details", priority: "Priority", parent: "Parent task", none: "None", manager: "Manager", noManager: "No manager is running", cancel: "Cancel",
    needProject: "A task belongs to a project. Open one first.", openProject: "Open a project",
  },
  {
    title: { task: "Tugas baru", research: "Riset baru", plan: "Rencana baru" }, create: { task: "Buat tugas", research: "Buat riset", plan: "Buat rencana" },
    option: { task: "Tugas", research: "Riset (pertanyaan untuk diselidiki)", plan: "Rencana (langkah yang menjadi tugas)" },
    help: {
      task: "Manager menerimanya sebagai catatan lalu merencanakannya. Ini bukan perintah untuk push atau deploy.",
      research: "Membuat docs/research/<name>.md di proyek ini; manager mengisi temuannya.",
      plan: "Membuat docs/plans/<name>.md di proyek ini; setiap langkah yang Anda tambahkan menjadi tugas.",
    },
    project: "Proyek", kind: "Jenis", question: "Pertanyaan", name: "Judul", details: "Rincian", priority: "Prioritas", parent: "Tugas induk", none: "Tidak ada", manager: "Manager", noManager: "Tidak ada manager yang berjalan", cancel: "Tidak jadi",
    needProject: "Tugas selalu milik satu proyek. Buka proyek dulu.", openProject: "Buka proyek",
  },
);

interface Props {
  open: boolean;
  onClose: () => void;
  /** The open project's id (its folder): the task belongs to it. */
  cwd: string;
  /** The all-projects page: the folders to choose from; `cwd` is the chosen one. */
  projects?: { id: string; name: string }[];
  /** `projects` is not read yet: an empty list does not mean there is none. */
  reading?: boolean;
  onProject?: (id: string) => void;
  managers: ManagerChoice[];
  /** The manager that gets the note: the current chat, else the newest one. */
  defaultManager: string;
  /** Open tasks a new one can be a subtask of. */
  parents: { id: number; title: string }[];
  onCreated: () => void;
}

/** New task form: title, body, priority, parent and the manager who plans it. */
export function CreateTask({ open, onClose, cwd, projects, reading, onProject, managers, defaultManager, parents, onCreated }: Props) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<TaskPriority>(DEFAULT_PRIORITY);
  const [parent, setParent] = useState("");
  const [manager, setManager] = useState("");
  const [kind, setKind] = useState<CreateKind>("task");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !cwd) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === "task") await createTask({ title: title.trim(), body: body.trim(), priority, cwd, parentId: parent ? Number(parent) : undefined, managerId: manager || defaultManager || undefined });
      else await createDoc(cwd, kind, title.trim());
      setTitle(""); setBody(""); setPriority(DEFAULT_PRIORITY); setParent("");
      onCreated();
      onClose();
    } catch (err) {
      setError(whyFailed(err));
    } finally {
      setBusy(false);
    }
  };
  const t = SAY();
  const noProject = !reading && projects?.length === 0;
  return (
    <SidePanel open={open} title={t.title[kind]} description={t.help[kind]} onClose={onClose}>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 text-sm sm:px-6">
        {noProject ? <EmptyState size="compact" title={t.needProject} action={{ label: t.openProject, href: workspaceHref(undefined) }} /> : <>
        {projects && <label className="flex flex-col gap-1">{t.project}
          {/* A parent task and a manager of the project left behind would be the wrong ones. */}
          <Select label={t.project} value={cwd} onChange={(e) => { setParent(""); setManager(""); onProject?.(e.target.value); }}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </label>}
        <label className="flex flex-col gap-1">{t.kind}
          <Select label={t.kind} value={kind} onChange={(e) => setKind(e.target.value as CreateKind)}>
            {KINDS.map((k) => <option key={k} value={k}>{t.option[k]}</option>)}
          </Select>
        </label>
        <label className="flex flex-col gap-1">{kind === "research" ? t.question : t.name}
          <input aria-label={t.name} required maxLength={TASK_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
        </label>
        {kind === "task" && <>
        <label className="flex flex-col gap-1">{t.details}
          <textarea aria-label={t.details} rows={4} maxLength={TASK_BODY_MAX} value={body} onChange={(e) => setBody(e.target.value)} className="rounded-md border bg-background p-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40" />
        </label>
        <label className="flex flex-col gap-1">{t.priority}
          <Select label={t.priority} value={priority} onChange={(e) => setPriority(Number(e.target.value) as TaskPriority)}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
          </Select>
        </label>
        <label className="flex flex-col gap-1">{t.parent}
          <Select label={t.parent} value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">{t.none}</option>
            {parents.map((p) => <option key={p.id} value={p.id}>T-{p.id} {p.title}</option>)}
          </Select>
        </label>
        <label className="flex flex-col gap-1">{t.manager}
          <Select label={t.manager} value={manager || defaultManager} onChange={(e) => setManager(e.target.value)}>
            {managers.length === 0 && <option value="">{t.noManager}</option>}
            {managers.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </Select>
        </label>
        </>}
        </>}
        {error &&<p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        <div className="mt-auto flex justify-end gap-2"><Button type="button" variant="outline" onClick={onClose}>{t.cancel}</Button>{!noProject && <Button type="submit" disabled={busy || !title.trim() || !cwd}>{t.create[kind]}</Button>}</div>
      </form>
    </SidePanel>
  );
}
