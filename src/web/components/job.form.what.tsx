import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Bot, CircleSlash, Send } from "lucide-react";
import { Segmented } from "@/components/job.form.when.tsx";
import { Field, fieldIds, INPUT, Section } from "@/components/job.field.tsx";
import { Picker, type PickerOption } from "@/components/job.picker.tsx";
import { TierBadge } from "@/components/tier.badge.tsx";
import { CHIP_FILL } from "@/lib/chip.style.ts";
import { cn } from "@/lib/cn.ts";
import { isMac } from "@/components/command.palette.tsx";
import { briefTemplates, type FieldErrors, type JobForm } from "@/lib/job.form.model.ts";
import { noProjectLabel } from "@/lib/job.place.ts";
import { words } from "../../lang/lang.ts";
import type { Tiers } from "@/lib/model.tier.ts";
import { BRIEF_MAX } from "../../jobs/job.limits.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";

const SAY = words(
  {
    inDivisions: (names: string) => `in ${names}`, recent: "Recent", all: "All projects", where: "Where", who: "Who", agent: "Agent", agentHint: "Runs each time on its own, with this agent's model and tools.",
    chooseAgent: "Choose an agent", noAgents: "No enabled agents. Turn one on in Agents.", project: "Project", filed: "Where the job is filed.", folder: "Only needed when the work is in a project's files.",
    chooseProject: "Choose a project", noProjects: "No projects yet. Open a folder in Workspace first.", what: "What", kind: "Kind of job", task: "Agent does a task", telegram: "Send me a Telegram message",
    message: "Message", brief: "Brief", telegramHint: "This exact text is sent to your Telegram each time.", specific: "Be specific: what to look at, what to produce, what not to touch.",
    wanted: "The message you want to receive", todo: "What the agent should do on every run", templates: "Brief templates", add: (label: string) => `Add template: ${label}`, ctrl: "Ctrl",
  },
  {
    inDivisions: (names) => `di ${names}`, recent: "Terbaru", all: "Semua proyek", where: "Di mana", who: "Siapa", agent: "Agent", agentHint: "Tiap kali berjalan sendiri, dengan model dan tool agent ini.",
    chooseAgent: "Pilih agent", noAgents: "Tidak ada agent yang aktif. Aktifkan satu di Agents.", project: "Proyek", filed: "Tempat jadwal disimpan.", folder: "Hanya perlu kalau pekerjaannya di berkas sebuah proyek.",
    chooseProject: "Pilih proyek", noProjects: "Belum ada proyek. Buka dulu sebuah folder di Workspace.", what: "Apa", kind: "Jenis jadwal", task: "Agent mengerjakan tugas", telegram: "Kirim pesan Telegram ke saya",
    message: "Pesan", brief: "Perintah", telegramHint: "Teks ini persis yang masuk ke Telegram Anda tiap kali.", specific: "Tulis jelas: apa yang dilihat, apa yang dihasilkan, apa yang tidak boleh disentuh.",
    wanted: "Pesan yang ingin Anda terima", todo: "Apa yang dikerjakan agent tiap kali jalan", templates: "Contoh perintah", add: (label) => `Pakai contoh: ${label}`, ctrl: "Ctrl",
  },
);

const RECENT_SHOWN = 5;
const CHIP = cn("inline-flex min-h-11 items-center rounded-full px-3 text-xs outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8", CHIP_FILL);

/** Agent options: face, name, role line, tier and model, and the divisions it works in. */
export function agentOptions(agents: readonly AgentRow[], divisionsOf: (name: string) => string[], tiers?: Partial<Tiers>): PickerOption[] {
  return agents.map((a) => {
    const div = divisionsOf(a.name);
    const model = a.alias ?? a.model_id ?? "";
    return {
      value: a.name, label: a.name, search: `${a.name} ${a.description ?? ""} ${div.join(" ")} ${a.tier ?? ""} ${model}`,
      icon: <AgentAvatar role={a.name} icon={a.icon} size={28} decorative />,
      hint: [a.description, div.length ? SAY().inDivisions(div.join(", ")) : null].filter(Boolean).join(" · "),
      meta: <span className="flex shrink-0 items-center gap-1.5">{a.tier && <TierBadge tier={a.tier} tiers={tiers} />}{model && <span className="hidden font-mono text-xs text-muted-foreground sm:inline">{model}</span>}</span>,
    };
  });
}

/** The first choice of every project menu of a schedule, and the default. */
export const noProjectOption = (): PickerOption => ({ value: "", label: noProjectLabel(), search: noProjectLabel(), icon: <CircleSlash aria-hidden className="size-4 shrink-0" /> });

/** `central` marks Central's own folder in the answer of /api/claude/projects. */
export type ScheduleProject = ClaudeProject & { central?: boolean };

/** Project options: the ones your jobs use and the most recent first, then the rest (the API lists them newest first). */
export function projectOptions(projects: readonly ScheduleProject[], usedByJobs: readonly string[]): PickerOption[] {
  const used = new Set(usedByJobs);
  const own = projects.filter((p) => !p.central);
  const ordered = [...own.filter((p) => used.has(p.cwd)), ...own.filter((p) => !used.has(p.cwd))];
  return ordered.map((p, i) => ({ value: p.cwd, label: p.name, hint: p.path_display, search: `${p.name} ${p.path_display}`, group: i < RECENT_SHOWN ? SAY().recent : SAY().all }));
}

interface FormPart { f: JobForm; set: <K extends keyof JobForm>(k: K, v: JobForm[K]) => void; errors: FieldErrors }
const describe = (id: string, err?: string) => (err ? fieldIds(id).error : fieldIds(id).hint);

/** Step 2: the agent that does it and the project it works in; for a Telegram message only where it is filed. */
export function WhoSection({ f, set, errors, agents, projects, loading }: FormPart & { agents: PickerOption[]; projects: PickerOption[]; loading: boolean }) {
  const telegram = f.type === "telegram";
  const t = SAY();
  return (
    <Section n={2} title={telegram ? t.where : t.who} id="job-who">
      {!telegram && (
        <Field id="job-agent" label={t.agent} error={errors.agent} hint={t.agentHint}>
          <Picker id="job-agent" label={t.agent} placeholder={t.chooseAgent} options={agents} value={f.agent} onChange={(v) => set("agent", v)} loading={loading}
            invalid={!!errors.agent} describedBy={describe("job-agent", errors.agent)} empty={t.noAgents} />
        </Field>
      )}
      <Field id="job-project" label={t.project} error={errors.project} hint={telegram ? t.filed : t.folder}>
        <Picker id="job-project" label={t.project} placeholder={t.chooseProject} options={[noProjectOption(), ...projects]} value={f.project} onChange={(v) => set("project", v)} loading={loading}
          invalid={!!errors.project} describedBy={describe("job-project", errors.project)} empty={t.noProjects} />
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
  const t = SAY();
  return (
    <Section n={1} title={t.what} id="job-what">
      {!editing && (
        <Segmented name="job-kind" label={t.kind} value={telegram ? "telegram" : "agent"} onChange={(v) => set("type", v === "telegram" ? "telegram" : "schedule")}
          options={[{ id: "agent", label: t.task, icon: <Bot aria-hidden className="size-4" /> }, { id: "telegram", label: t.telegram, icon: <Send aria-hidden className="size-4" /> }]} />
      )}
      <Field id="job-brief" label={telegram ? t.message : t.brief} error={errors.brief}
        aside={<span aria-live="polite" className={`text-xs tabular-nums ${len > BRIEF_MAX * 0.9 ? "text-tone-warning-fg" : "text-muted-foreground"}`}>{len} / {BRIEF_MAX}</span>}
        hint={<>{telegram ? t.telegramHint : t.specific} <kbd className="font-sans">{isMac() ? "⌘" : t.ctrl}↵</kbd> {submitHint}.</>}>
        <textarea id="job-brief" value={f.brief} onChange={(e) => set("brief", e.target.value)} rows={4} placeholder={telegram ? t.wanted : t.todo}
          aria-invalid={!!errors.brief || undefined} aria-describedby={describe("job-brief", errors.brief)} className={`${INPUT} resize-y leading-relaxed`} />
        {!telegram && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t.templates}>
            {briefTemplates().map((b) => (
              <button key={b.label} type="button" className={CHIP} aria-label={t.add(b.label)} onClick={() => set("brief", f.brief.trim() ? `${f.brief.trimEnd()}\n\n${b.text}` : b.text)}>{b.label}</button>
            ))}
          </div>
        )}
      </Field>
    </Section>
  );
}
