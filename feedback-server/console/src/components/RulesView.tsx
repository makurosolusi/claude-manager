import { useCallback, useEffect, useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import type { Rule, RuleAction, RuleMatch } from "../lib/types.ts";
import { Badge } from "../ui/badge.tsx";
import { Button } from "../ui/button.tsx";
import { RuleForm } from "./RuleForm.tsx";
import { useNotify } from "./Toasts.tsx";

const part = (o: object): string => Object.entries(o).map(([k, v]) => `${k} ${String(v)}`).join(", ");

/** A rule in words: "project demo, kind bug → priority p1". Plain text. */
export const describeRule = (match: RuleMatch, action: RuleAction): string => `${part(match)} → ${part(action)}`;

/** The rules, in the order they run on submit, with on/off and delete, and a form for a new one. */
export function RulesView() {
  const api = useApi();
  const notify = useNotify();
  const [rules, setRules] = useState<Rule[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (after?: number) => {
    try {
      const r = await api.call<{ rules: Rule[]; nextAfter: number | null }>("GET", `/v1/admin/rules?limit=50${after ? `&after=${after}` : ""}`);
      setRules((all) => (after ? [...all, ...r.rules] : r.rules));
      setNext(r.nextAfter);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [api]);
  useEffect(() => { void load(); }, [load]);

  const toggle = async (r: Rule) => {
    try {
      const u = await api.call<Rule>("PATCH", `/v1/admin/rules/${r.id}`, { enabled: !r.enabled });
      setRules((all) => all.map((x) => (x.id === u.id ? u : x)));
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  const remove = async (r: Rule) => {
    if (!window.confirm(`Delete rule #${r.id}? Items it already changed stay as they are.`)) return;
    try {
      await api.call("DELETE", `/v1/admin/rules/${r.id}`);
      setRules((all) => all.filter((x) => x.id !== r.id));
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">Rules run on every new report, oldest rule first. Each use is written to the audit log.</p>
      <RuleForm onCreated={() => void load()} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <ul className="flex flex-col gap-2">
        {rules.length === 0 && <li className="text-muted-foreground">No rules yet.</li>}
        {rules.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
            <Badge variant={r.enabled ? "default" : "outline"}>#{r.id}</Badge>
            <span className={`flex-1 text-sm ${r.enabled ? "" : "text-muted-foreground line-through"}`}>{describeRule(r.match, r.action)}</span>
            <Button size="sm" variant="outline" onClick={() => void toggle(r)}>{r.enabled ? "Turn off" : "Turn on"}</Button>
            <Button size="sm" variant="destructive" onClick={() => void remove(r)}>Delete</Button>
          </li>
        ))}
      </ul>
      {next !== null && <div><Button size="sm" variant="outline" onClick={() => void load(next)}>Load more</Button></div>}
    </section>
  );
}
