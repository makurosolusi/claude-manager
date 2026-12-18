import { useState, type FormEvent } from "react";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { createDoc, createTask, whyFailed } from "@/lib/tasks.client.ts";
import { DEFAULT_PRIORITY, PRIORITY_LABELS, TASK_BODY_MAX, TASK_TITLE_MAX, type TaskPriority } from "../../tasks/tasks.types.ts";

export interface ManagerChoice { id: string; label: string }
const FIELD = "h-9 w-full rounded-md border bg-background px-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40 max-sm:min-h-11";
const PRIORITIES: TaskPriority[] = [0, 1, 2, 3];
type CreateKind = "task" | "research" | "plan";
const KIND_TITLE: Record<CreateKind, string> = { task: "New task", research: "New research", plan: "New plan" };
const KIND_OPTION: Record<CreateKind, string> = { task: "Task", research: "Research (a question to investigate)", plan: "Plan (steps that become tasks)" };
const DOC_HELP: Record<Exclude<CreateKind, "task">, string> = {
  research: "Creates docs/research/<name>.md in this project; the manager fills in the findings.",
  plan: "Creates docs/plans/<name>.md in this project; each step you add becomes a task.",
};

interface Props {
  open: boolean;
  onClose: () => void;
  /** The open project's id (its folder): the task belongs to it. */
  cwd: string;
  managers: ManagerChoice[];
  /** The manager that gets the note: the current chat, else the newest one. */
  defaultManager: string;
  /** Open tasks a new one can be a subtask of. */
  parents: { id: number; title: string }[];
  onCreated: () => void;
}

/** New task form: title, body, priority, parent and the manager who plans it. */
export function CreateTask({ open, onClose, cwd, managers, defaultManager, parents, onCreated }: Props) {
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
    if (!title.trim()) return;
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
  return (
    <SidePanel open={open} title={KIND_TITLE[kind]} description={kind === "task" ? "The manager gets it as a note and plans it. It is not an order to push or deploy." : DOC_HELP[kind]} onClose={onClose}>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 text-sm sm:px-6">
        <label className="flex flex-col gap-1">Kind
          <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as CreateKind)} className={FIELD}>
            {(Object.keys(KIND_TITLE) as CreateKind[]).map((k) => <option key={k} value={k}>{KIND_OPTION[k]}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">{kind === "research" ? "Question" : "Title"}
          <input aria-label="Title" required maxLength={TASK_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
        </label>
        {kind === "task" && <>
        <label className="flex flex-col gap-1">Details
          <textarea aria-label="Details" rows={4} maxLength={TASK_BODY_MAX} value={body} onChange={(e) => setBody(e.target.value)} className="rounded-md border bg-background p-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40" />
        </label>
        <label className="flex flex-col gap-1">Priority
          <select aria-label="Priority" value={priority} onChange={(e) => setPriority(Number(e.target.value) as TaskPriority)} className={FIELD}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">Parent task
          <select aria-label="Parent task" value={parent} onChange={(e) => setParent(e.target.value)} className={FIELD}>
            <option value="">None</option>
            {parents.map((p) => <option key={p.id} value={p.id}>T-{p.id} {p.title}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">Manager
          <select aria-label="Manager" value={manager || defaultManager} onChange={(e) => setManager(e.target.value)} className={FIELD}>
            {managers.length === 0 && <option value="">No manager is running</option>}
            {managers.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        </>}
        {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        <div className="mt-auto flex justify-end gap-2"><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !title.trim()}>{KIND_TITLE[kind].replace("New", "Create")}</Button></div>
      </form>
    </SidePanel>
  );
}
