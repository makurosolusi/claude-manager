import { useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { CATEGORIES, KINDS, PRIORITIES, type Rule, type RuleAction, type RuleMatch } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { useNotify } from "./Toasts.tsx";

const SELECT = "h-9 rounded-md border border-input bg-transparent px-2 text-sm";

/** The match and action the server takes: empty fields are left out. */
export function ruleBody(m: Record<keyof RuleMatch, string>, a: Record<"category" | "priority" | "assign" | "label", string>, spam: boolean): { match: RuleMatch; action: RuleAction } {
  const match: RuleMatch = {};
  for (const k of ["project", "kind", "textContains", "category"] as const) if (m[k].trim()) match[k] = m[k].trim();
  const action: RuleAction = {};
  for (const k of ["category", "priority", "assign", "label"] as const) if (a[k].trim()) action[k] = a[k].trim();
  if (spam) action.status = "spam";
  return { match, action };
}

const fill = <T extends string>(src: Partial<Record<T, string>> | undefined, keys: readonly T[]): Record<T, string> =>
  Object.fromEntries(keys.map((k) => [k, src?.[k] ?? ""])) as Record<T, string>;

/** Make a rule: "when a report matches ... then ...". `initial` prefills it (from an item), so creating takes one more click. */
export function RuleForm({ initial, onCreated }: { initial?: { match?: RuleMatch; action?: RuleAction }; onCreated: (r: Rule) => void }) {
  const api = useApi();
  const notify = useNotify();
  const [m, setM] = useState(fill(initial?.match, ["project", "kind", "textContains", "category"] as const));
  const [a, setA] = useState(fill(initial?.action, ["category", "priority", "assign", "label"] as const));
  const [spam, setSpam] = useState(initial?.action?.status === "spam");
  const body = ruleBody(m, a, spam);
  const ready = Object.keys(body.match).length > 0 && Object.keys(body.action).length > 0;
  const create = async () => {
    try {
      const r = await api.call<Rule>("POST", "/v1/admin/rules", body);
      notify({ text: `Rule #${r.id} created` });
      onCreated(r);
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  const sm = (k: keyof typeof m) => (v: string) => setM({ ...m, [k]: v });
  const sa = (k: keyof typeof a) => (v: string) => setA({ ...a, [k]: v });
  const select = (label: string, value: string, list: readonly string[], on: (v: string) => void) => (
    <select className={SELECT} aria-label={label} value={value} onChange={(e) => on(e.target.value)}>
      <option value="">{label}</option>
      {list.map((x) => <option key={x} value={x}>{x}</option>)}
    </select>
  );
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-sm">When</strong>
        <Input className="max-w-36" placeholder="Project" aria-label="Match project" value={m.project} onChange={(e) => sm("project")(e.target.value)} />
        {select("Match kind", m.kind, KINDS, sm("kind"))}
        {select("Match category", m.category, CATEGORIES, sm("category"))}
        <Input className="max-w-48" placeholder="Text contains" aria-label="Match text" value={m.textContains} onChange={(e) => sm("textContains")(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-sm">Then</strong>
        {select("Set category", a.category, CATEGORIES, sa("category"))}
        {select("Set priority", a.priority, PRIORITIES, sa("priority"))}
        <Input className="max-w-36" placeholder="Assign to" aria-label="Assign to" value={a.assign} onChange={(e) => sa("assign")(e.target.value)} />
        <Input className="max-w-32" placeholder="Add label" aria-label="Add label" value={a.label} onChange={(e) => sa("label")(e.target.value)} />
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={spam} onChange={(e) => setSpam(e.target.checked)} /> Mark as spam</label>
      </div>
      <div><Button disabled={!ready} onClick={() => void create()}>Create rule</Button></div>
    </div>
  );
}
