import { Coins, Cpu, FileText, ShieldAlert, TriangleAlert, UserRound, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { FactList } from "@/components/agent.card.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { answerText, deleteAnswer, editAnswer, modelText, ownerLabel, ownerLink, statusLabel, statusText } from "@/lib/agents.owner.ts";
import { AGENTS_PATH, toolsLabel } from "@/lib/agents.table.ts";
import { groupLabel, groupTools, toolsSentence } from "@/lib/agent.prompt.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { scopeState, ScopeChip } from "@/components/agent.cells.tsx";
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
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    warnings: "Warnings", pinned: (pin: string) => `Pinned to ${pin}`, tierRouted: "Tier-routed: changes when you run ", tierCommand: (tier: string) => `claude-manager tier set ${tier} <model-id>`,
    modelTitle: "Model & effort", effort: "Effort: ", effortByFile: "set by its file, if at all", effortSame: "same as the session that starts it",
    unknownTools: "Not known, its file was not found.", noToolList: "Claude Code does not publish its tool list.",
    builtinNothing: "It is part of Claude Code, so there is nothing to show here.", noFile: "Its file was not found.",
    allTools: "All tools except Agent", allExcept: (names: string) => `All tools except ${names}`,
    tools: "Tools", highRisk: " (high risk)", redTools: "Red tools can run commands, change files or reach the network.",
    files: "Files", notWritten: "Not written to any file yet.", copyPath: (key: string) => `Copy ${key} path`,
    owner: "Owner", status: "Status", edit: "Edit", delete: "Delete", whose: "Whose agent is this",
    requests: "Requests", cost: "Cost (est.)", lastUsed: "Last used", rerouted: "Rerouted",
    usageTitle: "Usage, last 30 days", byModel: "View usage by model",
  },
  {
    warnings: "Peringatan", pinned: (pin) => `Dikunci ke ${pin}`, tierRouted: "Mengikuti tier: berubah saat Anda menjalankan ", tierCommand: (tier) => `claude-manager tier set ${tier} <model-id>`,
    modelTitle: "Model & tingkat usaha", effort: "Tingkat usaha: ", effortByFile: "diatur oleh filenya, kalau ada", effortSame: "sama dengan sesi yang menjalankannya",
    unknownTools: "Tidak diketahui, filenya tidak ditemukan.", noToolList: "Claude Code tidak menerbitkan list tool-nya.",
    builtinNothing: "Ini bagian dari Claude Code, jadi tidak ada yang bisa ditampilkan di sini.", noFile: "Filenya tidak ditemukan.",
    allTools: "Semua tool kecuali Agent", allExcept: (names) => `Semua tool kecuali ${names}`,
    tools: "Tools", highRisk: " (risiko tinggi)", redTools: "Tool berwarna merah bisa menjalankan perintah, mengubah file, atau mengakses jaringan.",
    files: "File", notWritten: "Belum ditulis ke file mana pun.", copyPath: (key) => `Salin lokasi file ${key}`,
    owner: "Pemilik", status: "Status", edit: "Ubah", delete: "Hapus", whose: "Agent ini milik siapa",
    requests: "Permintaan", cost: "Biaya (perkiraan)", lastUsed: "Terakhir dipakai", rerouted: "Dialihkan",
    usageTitle: "Pemakaian, 30 hari terakhir", byModel: "Lihat pemakaian per model",
  },
);

/** Per-agent warnings in the warning tone; nothing when there are none. */
export function WarningsPanel({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <Panel icon={TriangleAlert} title={SAY().warnings} count={warnings.length} className={TONE_CLASSES.warning.badge}>
      <ul className="flex flex-col gap-2 text-[13px]">
        {warnings.map((w) => <li key={w} className="flex items-start gap-2"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />{w}</li>)}
      </ul>
    </Panel>
  );
}

/** What decides this agent's model, in words. */
function modelNote(a: AgentDetail): ReactNode {
  if (a.pin) return SAY().pinned(a.pin);
  if (a.tier) return <>{SAY().tierRouted}<code className="font-mono">{SAY().tierCommand(a.tier)}</code></>;
  return modelText(a);
}

/** Model chain plus the tier → model ID it resolves to. */
export function ModelPanel({ agent, tiers }: { agent: AgentDetail; tiers?: Tiers }) {
  const t = SAY();
  return (
    <Panel icon={Cpu} title={t.modelTitle}>
      {(agent.tier || agent.pin || agent.alias) && <ModelChain row={agent} tiers={tiers} className="flex-wrap whitespace-normal" />}
      <p className="text-xs text-muted-foreground">{modelNote(agent)}</p>
      <p className="text-sm"><span className="text-muted-foreground">{t.effort}</span>{agent.effort ?? (agent.kind === "external" ? t.effortByFile : t.effortSame)}</p>
    </Panel>
  );
}

/** Tools of an agent claude-manager doesn't manage: only what its file or Claude Code's docs say. */
const externalTools = (a: AgentDetail) => (a.source !== "builtin" && !a.origin ? SAY().unknownTools : toolsLabel(a).replace(/^—$/, SAY().noToolList));
/** Why a file or prompt is missing, for an agent that is not ours. */
export const missing = (a: AgentDetail, ours: string) => (a.kind !== "external" ? ours : a.source === "builtin" ? SAY().builtinNothing : SAY().noFile);

/** Tool chips with icons, or the inherit-all note. */
export function ToolsPanel({ agent }: { agent: AgentDetail }) {
  const t = SAY();
  const note: ReactNode = agent.kind === "external" ? externalTools(agent) : agent.disallowed_tools?.length ? t.allExcept(agent.disallowed_tools.join(", ")) : t.allTools;
  return (
    <Panel icon={Wrench} title={t.tools} count={agent.tools?.length}>
      {!agent.tools ? <p className="text-sm text-muted-foreground">{note}</p> : (
        <>
          <p className="text-sm">{toolsSentence(agent.tools)}</p>
          <dl className="flex flex-col gap-2">
            {groupTools(agent.tools).map((g) => (
              <div key={g.group} className="flex flex-wrap items-center gap-1.5">
                <dt className="w-14 shrink-0 text-xs text-muted-foreground">{groupLabel(g.group)}</dt>
                {g.tools.map((name) => {
                  const high = toolRiskOf(name).risk === "high";
                  const I = high ? ShieldAlert : toolIcon(name); // the legend below shows the same picture
                  return <dd key={name} className={cn("inline-flex h-6 items-center gap-1 rounded-sm bg-foreground/[0.06] px-1.5 font-mono text-xs", high && TONE_CLASSES.danger.badge)}><I aria-hidden className="size-3.5 opacity-70" />{name}{high && <span className="sr-only">{t.highRisk}</span>}</dd>;
                })}
              </div>
            ))}
          </dl>
          {agent.tools.some((t) => toolRiskOf(t).risk === "high") && <p className="text-xs text-muted-foreground"><ShieldAlert aria-hidden className={cn("mr-1 inline-block size-3 shrink-0 align-[-2px]", TONE_CLASSES.danger.text)} />{t.redTools}</p>}
        </>
      )}
    </Panel>
  );
}

/** One row per scope file: chip, state, path (mono) and copy. External agents show their single file. */
export function FilesPanel({ agent }: { agent: AgentDetail }) {
  const files = agent.scopes.length ? agent.scopes.map((s) => ({ key: s.scope, path: s.path, chip: <ScopeChip scope={s} />, state: s.state })) : agent.file_path ? [{ key: "file", path: agent.file_path, chip: null, state: null }] : [];
  const t = SAY();
  return (
    <Panel icon={FileText} title={t.files}>
      {!files.length ? <p className="text-sm text-muted-foreground">{missing(agent, t.notWritten)}</p> : (
        <ul className="flex flex-col gap-2">
          {files.map((f) => (
            <li key={f.key} className="flex items-start gap-2">
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-center gap-2 text-xs text-muted-foreground">{f.chip}{f.state && scopeState(f.state)}</span>
                <code className="font-mono text-[11px] leading-snug break-all">{f.path}</code>
              </span>
              <CopyButton text={f.path} label={t.copyPath(f.key)} />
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
  const t = SAY();
  const word = statusLabel(s.word);
  const rows: [string, string][] = [[t.owner, ownerLabel(agent)], [t.status, s.why ? `${word}, ${s.why}.` : word], [t.edit, answerText(editAnswer(agent, write))], [t.delete, answerText(deleteAnswer(agent, write))]];
  return (
    <Panel icon={UserRound} title={t.whose}action={link && <a href={link.href} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-sm:min-h-11")}>{link.label}</a>}>
      <FactList facts={rows} />
    </Panel>
  );
}

/** 30-day usage with a link to the Usage tab filtered to this agent. */
export function UsagePanel({ agent }: { agent: AgentDetail }) {
  const u = agent.usage;
  const t = SAY();
  const rows: [string, ReactNode][] = [
    [t.requests, fmtInt(u.requests)], [t.cost, <CostCell usd={u.cost_usd} unpriced={u.unpriced} />], [t.lastUsed, <RelativeTime iso={u.last_ts} />],
    ...(u.rerouted_pct === null ? [] : [[t.rerouted, <span className={cn("tabular-nums", u.rerouted_pct > 0 && TONE_CLASSES.warning.text)}>{u.rerouted_pct.toFixed(1)}%</span>] as [string, ReactNode]]),
  ];
  return (
    <Panel icon={Coins} title={t.usageTitle}action={<a href={hashHref(AGENTS_PATH, { tab: "usage", q: agent.name })} className="text-xs underline-offset-2 hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{t.byModel}</a>}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px]">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>)}
      </dl>
    </Panel>
  );
}
