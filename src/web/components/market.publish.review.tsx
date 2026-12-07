import type { AgentPreview } from "../../market/market.publish.ts";
import type { PackPreview } from "../../market/market.publish.pack.ts";
import type { ScrubFinding } from "../../market/market.publish.scrub.ts";
import { PromptDiff } from "@/components/market.hire.dialog.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";

// The dry run as the owner reviews it: the market's lint, the scrub, the exact agent.md and its diff against the last publish.

const ROSTER_LABEL = { packaged: "Packaged", bundled: "Included with claude-manager", "claude-code": "Built into Claude Code" } as const;

function Scrub({ findings }: { findings: ScrubFinding[] }) {
  if (!findings.length) return <p className="text-sm text-muted-foreground">Scrub: nothing personal or secret found.</p>;
  return (
    <ul aria-label="Scrub findings" className="flex flex-col gap-1 text-sm">
      {findings.map((f, i) => (
        <li key={i} className={f.level === "refuse" ? "text-tone-danger-fg" : "text-tone-warning-fg"}>
          <span className="font-medium">{f.level === "refuse" ? "Remove" : "Check"} {f.rule.replace("-", " ")}</span> at {f.where}:{f.line}: <code className="font-mono text-xs break-all">{f.excerpt}</code>
        </li>
      ))}
    </ul>
  );
}

function Lint({ p }: { p: AgentPreview }) {
  if (p.action === "unchanged") return null;
  if (!p.lint) return <p className="text-sm text-tone-warning-fg">The market's check did not run: save a publish token in Settings › Market first.</p>;
  if (p.lint.ok) return <p className="text-sm text-muted-foreground">Market check passed{p.lint.quality !== null ? ` (quality ${p.lint.quality}/100)` : ""}{p.lint.reviewReasons.length ? `; a moderator will review it (${p.lint.reviewReasons.join(", ")})` : ""}.</p>;
  const issues = [p.lint.error, ...p.lint.issues].filter((i): i is NonNullable<typeof i> => !!i);
  return (
    <ul aria-label="Market check problems" className="flex flex-col gap-1 text-sm text-tone-danger-fg">
      {[...new Map(issues.map((i) => [`${i.code}:${i.message}`, i])).values()].map((i) => <li key={`${i.code}:${i.message}`}>{i.message}</li>)}
    </ul>
  );
}

/** The bundled skill's files: the list, and each file's whole text in a scrollable, escaped box (React escapes it). */
function SkillFiles({ files }: { files: AgentPreview["files"] }) {
  if (!files.length) return null;
  return (
    <section aria-label="Skill files" className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">Skill files ({files.length}): all of it runs or is read on the hirer's machine</h4>
      {files.map((f) => (
        <details key={f.path}>
          <summary className="min-h-11 cursor-pointer text-sm sm:min-h-0"><code className="font-mono text-xs">{f.path}</code> <span className="text-muted-foreground">{f.size} bytes, {f.mode}</span></summary>
          <pre aria-label={f.path} className="mt-2 max-h-72 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-xs whitespace-pre-wrap">{f.content}</pre>
        </details>
      ))}
    </section>
  );
}

const ACTION = { create: "New on the market", update: "New version", unchanged: "Unchanged" } as const;

/** One agent's dry run; `previous` is the file the market holds, for the diff. */
export function AgentReview({ p, previous }: { p: AgentPreview; previous: string | null }) {
  return (
    <section aria-label={`Review ${p.local}`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{p.id ?? p.slug}</h3>
        <ToneBadge tone={p.action === "unchanged" ? "neutral" : "info"}>{ACTION[p.action]} v{p.version}</ToneBadge>
      </div>
      <Lint p={p} />
      <Scrub findings={p.scrub} />
      {previous !== null && p.action !== "unchanged" && (<><h4 className="text-xs font-medium text-muted-foreground">Changes since the last publish</h4><PromptDiff current={previous} next={p.agentMd} /></>)}
      <details open={previous === null}>
        <summary className="min-h-11 cursor-pointer text-sm font-medium sm:min-h-0">Exactly what is uploaded (agent.md)</summary>
        <pre aria-label="agent.md" className="mt-2 max-h-72 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-xs whitespace-pre-wrap">{p.agentMd}</pre>
      </details>
      <SkillFiles files={p.files} />
    </section>
  );
}

/** A division's dry run: the pack, the whole team with where each member comes from, and each member's own review. */
export function PackReview({ p }: { p: PackPreview }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm"><span className="font-semibold">{p.id ?? p.slug}</span> v{p.version}: {p.members.length} agent{p.members.length === 1 ? "" : "s"} go up one by one, then the pack.</p>
      <ul aria-label="Team" className="flex flex-col gap-1 text-sm">
        {p.roster.map((r) => <li key={r.name}><span className="font-medium">{r.name}</span> <span className="text-muted-foreground">{ROSTER_LABEL[r.source]}</span></li>)}
      </ul>
      {p.notIncluded.length > 0 && <p className="text-sm text-muted-foreground">Left out: {p.notIncluded.map((n) => `${n.name} (${n.reason})`).join(", ")}.</p>}
      {p.warnings.map((w) => <p key={w} className="text-sm text-tone-warning-fg">{w}</p>)}
      <Scrub findings={p.scrub} />
      {p.members.map((m) => <AgentReview key={m.local} p={m} previous={null} />)}
    </div>
  );
}
