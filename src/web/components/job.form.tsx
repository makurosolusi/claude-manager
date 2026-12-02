import { useState, type FormEvent, type ReactNode } from "react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ReminderModal } from "@/components/reminder.modal.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { capsHint, DEFAULT_CAPS, EMPTY_FORM, jobBody, PRESET_LABEL, WEEKDAY_SHORT, type JobForm, type SchedulePreset } from "@/lib/jobs.client.ts";
import { BRIEF_MAX, MIN_EVERY_MIN } from "../../jobs/job.limits.ts";
import type { AgentsResponse } from "../../server/agents.types.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";

const FIELD = "min-h-11 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 sm:text-sm dark:bg-input/30";
const LABEL = "flex flex-col gap-1.5 text-sm font-medium";
const TAP = "flex min-h-11 items-center gap-2 text-sm sm:min-h-0";
const PRESETS = Object.keys(PRESET_LABEL) as SchedulePreset[];

const Num = ({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint: ReactNode }) => (
  <label className={LABEL}>{label}
    <input type="number" inputMode="decimal" min={0} step="any" value={value} onChange={(e) => onChange(e.target.value)} className={FIELD} />
    <span className="text-xs font-normal text-muted-foreground">{hint}</span>
  </label>
);

function Form({ onSubmit, onClose }: { onSubmit: (body: Record<string, unknown>) => Promise<void>; onClose: () => void }) {
  const [f, setF] = useState<JobForm>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agents = (useApi<AgentsResponse>("/api/agents").data?.items ?? []).filter((a) => a.status === "enabled");
  const projects = useApi<ClaudeProject[]>("/api/claude/projects").data ?? [];
  const set = <K extends keyof JobForm>(k: K, v: JobForm[K]) => setF((x) => ({ ...x, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(jobBody(f));
      onClose();
    } catch (err) {
      setError(couldnt("add the job", err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };
  const days = (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Weekdays">
      {WEEKDAY_SHORT.map((d, i) => (
        <label key={d} className="flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md border px-2 text-sm sm:min-h-9 sm:min-w-0">
          <input type="checkbox" checked={f.days.includes(i)} onChange={(e) => set("days", e.target.checked ? [...f.days, i].sort() : f.days.filter((x) => x !== i))} className="size-4 accent-primary" />{d}
        </label>
      ))}
    </div>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="mt-3 flex flex-col gap-4">
      <div className="flex items-center gap-2">
        {f.agent && <AgentAvatar role={f.agent} size={32} decorative />}
        <label className={`${LABEL} flex-1`}>Agent
          <select required value={f.agent} onChange={(e) => set("agent", e.target.value)} className={FIELD}>
            <option value="">Choose an agent…</option>
            {agents.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
          </select>
        </label>
      </div>
      <label className={LABEL}>Project
        <select required value={f.project} onChange={(e) => set("project", e.target.value)} className={FIELD}>
          <option value="">Choose a project…</option>
          {projects.map((p) => <option key={p.cwd} value={p.cwd}>{p.name}</option>)}
        </select>
      </label>
      <label className={LABEL}>Brief
        <textarea required value={f.brief} onChange={(e) => set("brief", e.target.value)} maxLength={BRIEF_MAX} rows={3} placeholder="What the agent should do on every run" className={FIELD} />
      </label>
      <div className="flex gap-2" role="group" aria-label="Type">
        {(["schedule", "loop"] as const).map((t) => <Button key={t} type="button" className="max-sm:min-h-11" variant={f.type === t ? "default" : "outline"} aria-pressed={f.type === t} onClick={() => set("type", t)}>{t === "schedule" ? "Schedule" : "Loop"}</Button>)}
      </div>
      {f.type === "schedule" ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-medium">When</legend>
          <select aria-label="Schedule" value={f.preset} onChange={(e) => set("preset", e.target.value as SchedulePreset)} className={FIELD}>
            {PRESETS.map((p) => <option key={p} value={p}>{PRESET_LABEL[p]}</option>)}
          </select>
          {(f.preset === "daily" || f.preset === "weekdays" || (f.preset === "custom" && !f.everyMin.trim())) && (
            <label className={LABEL}>Time<input type="time" required value={f.at} onChange={(e) => set("at", e.target.value)} className={FIELD} /></label>
          )}
          {f.preset === "hours" && <Num label="Every how many hours" value={f.hours} onChange={(v) => set("hours", v)} hint="Whole hours, from 1." />}
          {f.preset === "custom" && (
            <>
              <Num label="Every N minutes (leave empty to use a time and weekdays)" value={f.everyMin} onChange={(v) => set("everyMin", v)} hint={`At least ${MIN_EVERY_MIN} minutes.`} />
              {!f.everyMin.trim() && days}
            </>
          )}
        </fieldset>
      ) : (
        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-medium">Loop</legend>
          <label className={LABEL}>Check command
            <input value={f.checkCmd} onChange={(e) => set("checkCmd", e.target.value)} placeholder="bun test" className={`${FIELD} font-mono`} />
            <span className="text-xs font-normal text-muted-foreground">Runs in the project after each run; exit 0 ends the job.</span>
          </label>
          {!f.checkCmd.trim() && <p role="note" className="text-sm text-tone-warning-fg">With no check command the loop stops only at the max runs.</p>}
          <Num label="Minutes between runs" value={f.gap} onChange={(v) => set("gap", v)} hint="At least 1." />
        </fieldset>
      )}
      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">Limits (defaults shown)</legend>
        <Num label="Max runs" value={f.maxRuns} onChange={(v) => set("maxRuns", v)} hint={`Default ${DEFAULT_CAPS.maxRuns}.`} />
        <Num label="Max minutes per run" value={f.maxRuntimeMin} onChange={(v) => set("maxRuntimeMin", v)} hint={`Default ${DEFAULT_CAPS.maxRuntimeMin}.`} />
        <Num label="Max dollars per day" value={f.usdPerDay} onChange={(v) => set("usdPerDay", v)} hint={`Default $${DEFAULT_CAPS.usdPerDay}.`} />
        <Num label="Pause after failures in a row" value={f.failPause} onChange={(v) => set("failPause", v)} hint={`Default ${DEFAULT_CAPS.failPause}.`} />
        <Num label="Expires in days" value={f.expiresDays} onChange={(v) => set("expiresDays", v)} hint="Default 7; you can extend it later." />
        <p className="self-end text-xs text-muted-foreground">{capsHint()} Runs never push or deploy.</p>
      </fieldset>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" className="max-sm:min-h-11" disabled={busy}>{busy ? "Working…" : "Add job"}</Button>
      </div>
    </form>
  );
}

/** The New job form in a dialog; `onSubmit` throws to show its message in the dialog. The form mounts only while open. */
export function JobDialog({ open, onSubmit, onClose }: { open: boolean; onSubmit: (body: Record<string, unknown>) => Promise<void>; onClose: () => void }) {
  return (
    <ReminderModal open={open} title="New job" onClose={onClose} wide>
      <Form onSubmit={onSubmit} onClose={onClose} />
    </ReminderModal>
  );
}
