import { useEffect, useId, useRef } from "react";
import { CircleCheck, UserPlus } from "lucide-react";
import type { PackHirePlanView, PackMemberPlanView } from "../../server/market.types.ts";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Input } from "@/components/ui/input.tsx";

/** One agent of the plan: hire or reuse (with the version note), its local name, tools with risk, and what is left out. */
export function PlanMember({ m }: { m: PackMemberPlanView }) {
  const reuse = m.action === "reuse";
  const notCopied = [...m.dropped, ...m.droppedTools.map((t) => `tool ${t}`)];
  return (
    <li className="flex flex-col gap-1.5 p-3">
      <p className="flex flex-wrap items-center gap-2">
        {reuse ? <ToneBadge tone="success" icon={CircleCheck}>Reuse</ToneBadge> : <ToneBadge tone="info" icon={UserPlus}>Hire</ToneBadge>}
        <strong className="font-semibold">{m.name}</strong>
        <span className="text-xs text-muted-foreground">{m.id} · v{m.version}</span>
      </p>
      {m.note && <p className="text-xs text-muted-foreground">{m.note}</p>}
      {m.description && <p className="line-clamp-2 text-muted-foreground">{m.description}</p>}
      <ul aria-label={`Tools of ${m.name}`} className="flex flex-wrap gap-1">
        {m.tools === null
          ? <li><ToneBadge tone="danger">All tools (the upstream names none)</ToneBadge></li>
          : m.tools.map((t) => <li key={t.name}><ToneBadge tone={t.risk === "high" ? "danger" : "neutral"}>{t.name}</ToneBadge></li>)}
      </ul>
      {!reuse && notCopied.length > 0 && (
        <p className="text-xs text-muted-foreground">Not copied: {notCopied.map((k, i) => <span key={k}>{i > 0 && ", "}<code className="font-mono">{k}</code></span>)}</p>
      )}
    </li>
  );
}

interface Props { plan: PackHirePlanView; divisionId: string; onDivisionId: (v: string) => void; disabled: boolean }

/** What a pack hire will do: the division id (editable), every agent, and the full rules. All pack text is plain text. */
export function PlanBody({ plan, divisionId, onDivisionId, disabled }: Props) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  // The plan arrives after the dialog opened (Modal focused Close): put the cursor on the one field the owner may change.
  useEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  const hires = plan.members.filter((m) => m.action === "hire").length;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-foreground"><strong className="font-semibold">Agents run with your tools. Review before hiring.</strong> {plan.pack.name} v{plan.pack.version} from {plan.market.name}, signature checked. Adds {hires} new agent{hires === 1 ? "" : "s"} and reuses {plan.members.length - hires}.</p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="font-medium">Division id</label>
        <Input ref={field} id={id} value={divisionId} disabled={disabled} autoComplete="off" spellCheck={false} onChange={(e) => onDivisionId(e.target.value)} />
        <p className="text-xs text-muted-foreground">The name of this division in your team. Change it if one with this id exists.</p>
      </div>
      {plan.warnings.map((w) => <p key={w} role="alert" className="text-sm text-tone-warning-fg">{w}</p>)}
      <ul aria-label="Agents in this plan" tabIndex={0} className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-lg border">{plan.members.map((m) => <PlanMember key={m.id} m={m} />)}</ul>
      <details className="rounded-lg border p-3">
        <summary className="min-h-6 cursor-pointer font-medium">Division rules</summary>
        <pre tabIndex={0} aria-label="Division rules" className="mt-2 max-h-56 overflow-auto font-sans break-words whitespace-pre-wrap text-muted-foreground">{plan.pack.rules || "No rules written."}</pre>
      </details>
    </div>
  );
}
