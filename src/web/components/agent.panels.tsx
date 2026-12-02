import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { FactList } from "@/components/agent.card.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { answerText, deleteAnswer, editAnswer, modelText, ownerLabel, ownerLink, statusText } from "@/lib/agents.owner.ts";
import { AGENTS_PATH, toolsLabel } from "@/lib/agents.table.ts";
import { groupTools, toolsSentence } from "@/lib/agent.prompt.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { ScopeChip } from "@/components/agent.cells.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { ModelChain } from "@/components/model.chain.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import type { Tiers } from "@/lib/model.tier.ts";
import { toolRiskOf } from "@/lib/market.view.ts";

const ALL_TOOLS = "All tools except Agent";

/** Per-agent warnings in the warning tone; nothing when there are none. */
export function WarningsPanel({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <Panel title="Warnings" count={warnings.length} className={TONE_CLASSES.warning.badge}>
      <ul className="flex flex-col gap-2 text-[13px]">
        {warnings.map((w) => <li key={w} className="flex items-start gap-2"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />{w}</li>)}
      </ul>
    </Panel>
  );
}

/** What decides this agent's model, in words. */
function modelNote(a: AgentDetail): ReactNode {
  if (a.pin) return `Pinned to ${a.pin}`;
  if (a.tier) return <>Tier-routed: changes when you run <code className="font-mono">claude-manager tier set {a.tier} &lt;model-id&gt;</code></>;
  return modelText(a);
}

/** Model chain plus the tier → model ID it resolves to. */
export function ModelPanel({ agent, tiers }: { agent: AgentDetail; tiers?: Tiers }) {
  return (
    <Panel title="Model & effort">
      {(agent.tier || agent.pin || agent.alias) && <ModelChain row={agent} tiers={tiers} className="flex-wrap whitespace-normal" />}
      <p className="text-xs text-muted-foreground">{modelNote(agent)}</p>
      <p className="text-sm"><span className="text-muted-foreground">Effort: </span>{agent.effort ?? (agent.kind === "external" ? "set by its file, if at all" : "same as the session that starts it")}</p>
    </Panel>
  );
}

/** Tools of an agent claude-manager doesn't manage: only what its file or Claude Code's docs say. */
const externalTools = (a: AgentDetail) => (a.source !== "builtin" && !a.origin ? "Not known, its file was not found." : toolsLabel(a).replace(/^—$/, "Claude Code does not publish its tool list."));
/** Why a file or prompt is missing, for an agent that is not ours. */
export const missing = (a: AgentDetail, ours: string) => (a.kind !== "external" ? ours : a.source === "builtin" ? "It is part of Claude Code, so there is nothing to show here." : "Its file was not found.");

/** Tool chips with icons, or the inherit-all note. */
export function ToolsPanel({ agent }: { agent: AgentDetail }) {
  const note: ReactNode = agent.kind === "external" ? externalTools(agent) : agent.disallowed_tools?.length ? `All tools except ${agent.disallowed_tools.join(", ")}` : ALL_TOOLS;
  return (
    <Panel title="Tools" count={agent.tools?.length}>
      {!agent.tools ? <p className="text-sm text-muted-foreground">{note}</p> : (
        <>
          <p className="text-sm">{toolsSentence(agent.tools)}</p>
          <dl className="flex flex-col gap-2">
            {groupTools(agent.tools).map((g) => (
              <div key={g.group} className="flex flex-wrap items-center gap-1.5">
                <dt className="w-14 shrink-0 text-xs text-muted-foreground">{g.group}</dt>
                {g.tools.map((t) => {
                  const I = toolIcon(t);
                  const high = toolRiskOf(t).risk === "high";
                  return <dd key={t} className={cn("inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 font-mono text-xs", high && TONE_CLASSES.danger.badge)}><I aria-hidden className="size-3.5 opacity-70" />{t}{high && <span className="sr-only"> (high risk)</span>}</dd>;
                })}
              </div>
            ))}
          </dl>
          {agent.tools.some((t) => toolRiskOf(t).risk === "high") && <p className="text-xs text-muted-foreground"><span className={cn("mr-1 inline-block size-2 rounded-full", TONE_CLASSES.danger.dot)} aria-hidden />Red tools can run commands, change files or reach the network.</p>}
        </>
      )}
    </Panel>
  );
}

/** One row per scope file: chip, state, path (mono) and copy. External agents show their single file. */
export function FilesPanel({ agent }: { agent: AgentDetail }) {
  const files = agent.scopes.length ? agent.scopes.map((s) => ({ key: s.scope, path: s.path, chip: <ScopeChip scope={s} />, state: s.state })) : agent.file_path ? [{ key: "file", path: agent.file_path, chip: null, state: null }] : [];
  return (
    <Panel title="Files">
      {!files.length ? <p className="text-sm text-muted-foreground">{missing(agent, "Not written to any file yet.")}</p> : (
        <ul className="flex flex-col gap-2">
          {files.map((f) => (
            <li key={f.key} className="flex items-start gap-2">
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-center gap-2 text-xs text-muted-foreground">{f.chip}{f.state}</span>
                <code className="font-mono text-[11px] leading-snug break-all">{f.path}</code>
              </span>
              <CopyButton text={f.path} label={`Copy ${f.key} path`} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Whose agent this is and what can be done with it, in words. */
export function OwnerPanel({ agent, write }: { agent: AgentDetail; write: boolean }) {
  const link = ownerLink(agent);
  const s = statusText(agent);
  const rows: [string, string][] = [["Owner", ownerLabel(agent)], ["Status", s.why ? `${s.word}, ${s.why}.` : s.word], ["Edit", answerText(editAnswer(agent, write))], ["Delete", answerText(deleteAnswer(agent, write))]];
  return (
    <Panel title="Whose agent is this" action={link && <a href={link.href} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-sm:min-h-11")}>{link.label}</a>}>
      <FactList facts={rows} />
    </Panel>
  );
}

/** 30-day usage with a link to the Usage tab filtered to this agent. */
export function UsagePanel({ agent }: { agent: AgentDetail }) {
  const u = agent.usage;
  const rows: [string, ReactNode][] = [
    ["Requests", fmtInt(u.requests)], ["Cost (est.)", <CostCell usd={u.cost_usd} unpriced={u.unpriced} />], ["Last used", <RelativeTime iso={u.last_ts} />],
    ...(u.rerouted_pct === null ? [] : [["Rerouted", <span className={cn("tabular-nums", u.rerouted_pct > 0 && TONE_CLASSES.warning.text)}>{u.rerouted_pct.toFixed(1)}%</span>] as [string, ReactNode]]),
  ];
  return (
    <Panel title="Usage, last 30 days" action={<a href={hashHref(AGENTS_PATH, { tab: "usage", q: agent.name })} className="text-xs underline-offset-2 hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">View usage by model</a>}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px]">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>)}
      </dl>
    </Panel>
  );
}
