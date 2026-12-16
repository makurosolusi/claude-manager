import { useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { CATEGORIES, PRIORITIES, type Item } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { RuleForm } from "./RuleForm.tsx";
import { useNotify } from "./Toasts.tsx";

const SELECT = "h-9 rounded-md border border-input bg-transparent px-2 text-sm";

/** The rule an item suggests: same project and kind (and category when set) get the category and priority this item has. */
export const ruleFrom = (i: Item) => ({
  match: { ...(i.project ? { project: i.project } : {}), kind: i.kind, ...(i.category ? { category: i.category } : {}) },
  action: { ...(i.priority ? { priority: i.priority } : {}), ...(i.assignedTo ? { assign: i.assignedTo } : {}) },
});

/** Group, category, priority and assignee of one item, edited in place (each change is one PATCH), and "make a rule like this". */
export function ItemTriage({ item, onChange }: { item: Item; onChange: (next: Item) => void }) {
  const api = useApi();
  const notify = useNotify();
  const [assignee, setAssignee] = useState(item.assignedTo ?? "");
  const [rule, setRule] = useState(false);
  const patch = async (body: Record<string, unknown>) => {
    try {
      onChange(await api.call<Item>("PATCH", `/v1/admin/items/${item.id}`, body));
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  const pick = (key: "category" | "priority", list: readonly string[], label: string) => (
    <select className={SELECT} aria-label={label} value={item[key] ?? ""} onChange={(e) => void patch({ [key]: e.target.value || null })}>
      <option value="">No {key}</option>
      {list.map((x) => <option key={x} value={x}>{x}</option>)}
    </select>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {pick("category", CATEGORIES, "Category")}
        {pick("priority", PRIORITIES, "Priority")}
        <Input className="max-w-40" aria-label="Assignee" placeholder="Assigned to" value={assignee} onChange={(e) => setAssignee(e.target.value)} />
        <Button size="sm" variant="outline" disabled={assignee.trim() === (item.assignedTo ?? "")} onClick={() => void patch({ assignedTo: assignee.trim() || null })}>Assign</Button>
        {item.groupId && <span className="text-sm text-muted-foreground">Group #{item.groupId}</span>}
        <Button size="sm" variant="outline" onClick={() => setRule(!rule)}>Make a rule like this</Button>
      </div>
      {rule && <RuleForm initial={ruleFrom(item)} onCreated={() => setRule(false)} />}
    </div>
  );
}
