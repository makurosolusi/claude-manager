import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Bot, Send } from "lucide-react";
import { Segmented } from "@/components/job.form.when.tsx";
import { Field, fieldIds, INPUT, Section } from "@/components/job.field.tsx";
import { Picker, type PickerOption } from "@/components/job.picker.tsx";
import { TierBadge } from "@/components/tier.badge.tsx";
import { isMac } from "@/components/command.palette.tsx";
import { BRIEF_TEMPLATES, type FieldErrors, type JobForm } from "@/lib/job.form.model.ts";
import type { Tiers } from "@/lib/model.tier.ts";
import { BRIEF_MAX } from "../../jobs/job.limits.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";

const RECENT_SHOWN = 5;
const CHIP = "inline-flex min-h-11 items-center rounded-full border px-3 text-xs outline-hidden hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8";

/** Agent options: face, name, role line, tier and model, and the divisions it works in. */
export function agentOptions(agents: readonly AgentRow[], divisionsOf: (name: string) => string[], tiers?: Partial<Tiers>): PickerOption[] {
  return agents.map((a) => {
    const div = divisionsOf(a.name);
    const model = a.alias ?? a.model_id ?? "";
    return {
      value: a.name, label: a.name, search: `${a.name} ${a.description ?? ""} ${div.join(" ")} ${a.tier ?? ""} ${model}`,
      icon: <AgentAvatar role={a.name} icon={a.icon} size={28} decorative />,
      hint: [a.description, div.length ? `in ${div.join(", ")}` : null].filter(Boolean).join(" · "),
      meta: <span className="flex shrink-0 items-center gap-1.5">{a.tier && <TierBadge tier={a.tier} tiers={tiers} />}{model && <span className="hidden font-mono text-xs text-muted-foreground sm:inline">{model}</span>}</span>,
    };
  });
}

/** Project options: the ones your jobs use and the most recent first, then the rest (the API lists them newest first). */
export function projectOptions(projects: readonly ClaudeProject[], usedByJobs: readonly string[]): PickerOption[] {
  const used = new Set(usedByJobs);
  const ordered = [...projects.filter((p) => used.has(p.cwd)), ...projects.filter((p) => !used.has(p.cwd))];
  return ordered.map((p, i) => ({ value: p.cwd, label: p.name, hint: p.path_display, search: `${p.name} ${p.path_display}`, group: i < RECENT_SHOWN ? "Recent" : "All projects" }));
}

interface FormPart { f: JobForm; set: <K extends keyof JobForm>(k: K, v: JobForm[K]) => void; errors: FieldErrors }
const describe = (id: string, err?: string) => (err ? fieldIds(id).error : fieldIds(id).hint);

/** False when a Telegram message already has its project: nobody runs and nothing is left to choose. */
export const needsWho = (f: Pick<JobForm, "type" | "project">): boolean => f.type !== "telegram" || !f.project;

/** Step 2: the agent that does it and the project it works in; for a Telegram message only where it is filed. */
export function WhoSection({ f, set, errors, agents, projects, loading }: FormPart & { agents: PickerOption[]; projects: PickerOption[]; loading: boolean }) {
  const telegram = f.type === "telegram";
  return (
    <Section n={2} title={telegram ? "Where" : "Who"} id="job-who">
      {!telegram && (
        <Field id="job-agent" label="Agent" error={errors.agent} hint="Runs each time on its own, with this agent's model and tools.">
          <Picker id="job-agent" label="Agent" placeholder="Choose an agent" options={agents} value={f.agent} onChange={(v) => set("agent", v)} loading={loading}
            invalid={!!errors.agent} describedBy={describe("job-agent", errors.agent)} empty="No enabled agents. Turn one on in Agents." />
        </Field>
      )}
      <Field id="job-project" label="Project" error={errors.project} hint={telegram ? "Where the job is filed." : "The folder the agent works in."}>
        <Picker id="job-project" label="Project" placeholder="Choose a project" options={projects} value={f.project} onChange={(v) => set("project", v)} loading={loading}
          invalid={!!errors.project} describedBy={describe("job-project", errors.project)} empty="No projects yet. Open a folder in Workspace first." />
      </Field>
    </Section>
  );
}

interface Props extends FormPart {
  /** What Cmd/Ctrl+Enter does: "creates the job" or "saves your changes". */
  submitHint: string;
  /** An edit keeps the job's kind. */
  editing?: boolean;
}

/** Step 1: what is done each time; for a Telegram job, the message. */
export function WhatSection({ f, set, errors, submitHint, editing }: Props) {
  const len = f.brief.trim().length;
  const telegram = f.type === "telegram";
  return (
    <Section n={1} title="What" id="job-what">
      {!editing && (
        <Segmented name="job-kind" label="Kind of job" value={telegram ? "telegram" : "agent"} onChange={(v) => set("type", v === "telegram" ? "telegram" : "schedule")}
          options={[{ id: "agent", label: "Agent does a task", icon: <Bot aria-hidden className="size-4" /> }, { id: "telegram", label: "Send me a Telegram message", icon: <Send aria-hidden className="size-4" /> }]} />
      )}
      <Field id="job-brief" label={telegram ? "Message" : "Brief"} error={errors.brief}
        aside={<span aria-live="polite" className={`text-xs tabular-nums ${len > BRIEF_MAX * 0.9 ? "text-tone-warning-fg" : "text-muted-foreground"}`}>{len} / {BRIEF_MAX}</span>}
        hint={<>{telegram ? "This exact text is sent to your Telegram each time." : "Be specific: what to look at, what to produce, what not to touch."} <kbd className="font-sans">{isMac() ? "⌘" : "Ctrl"}↵</kbd> {submitHint}.</>}>
        <textarea id="job-brief" value={f.brief} onChange={(e) => set("brief", e.target.value)} rows={4} placeholder={telegram ? "The message you want to receive" : "What the agent should do on every run"}
          aria-invalid={!!errors.brief || undefined} aria-describedby={describe("job-brief", errors.brief)} className={`${INPUT} resize-y leading-relaxed`} />
        {!telegram && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Brief templates">
            {BRIEF_TEMPLATES.map((t) => (
              <button key={t.label} type="button" className={CHIP} aria-label={`Add template: ${t.label}`}onClick={() => set("brief", f.brief.trim() ? `${f.brief.trimEnd()}\n\n${t.text}` : t.text)}>{t.label}</button>
            ))}
          </div>
        )}
      </Field>
    </Section>
  );
}
