import type { ReactNode } from "react";
import { CalendarClock, CircleAlert, Repeat } from "lucide-react";
import { Field, fieldIds, INPUT, Section } from "@/components/job.field.tsx";
import { cn } from "@/lib/cn.ts";
import type { FieldErrors, JobForm } from "@/lib/job.form.model.ts";
import { fmtRun, nextRuns, PRESETS, scheduleOf, scheduleSummary, WEEKDAY_SHORT } from "@/lib/job.schedule.ts";
import { MIN_GAP_MIN } from "../../jobs/job.limits.ts";

const SEG_ITEM = "flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-2 text-sm font-medium whitespace-nowrap text-muted-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring sm:min-h-8";

/** Segmented control on native radios: arrow keys move the choice, Tab leaves the group. */
export function Segmented<T extends string>({ name, label, value, options, onChange }: { name: string; label: string; value: T; options: { id: T; label: string; icon?: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-0.5 rounded-md bg-muted p-0.5">
      {options.map((o) => (
        <label key={o.id} className={SEG_ITEM}>
          <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => onChange(o.id)} className="sr-only" />{o.icon}{o.label}
        </label>
      ))}
    </div>
  );
}

const TYPE_HELP = {
  schedule: "Runs at set times until it expires or reaches its max runs.",
  loop: "Runs again and again with a short gap, until the check command passes or a limit stops it.",
  telegram: "Sends a fixed text to your paired Telegram at set times; no agent runs.",
} as const;

/** The plain-English summary and the next three run times, or the reason there are none. */
function Preview({ f, tz, now, error }: { f: JobForm; tz: string; now: number; error?: string }) {
  const s = scheduleOf(f);
  if ("error" in s) return null;
  const runs = nextRuns(s.schedule, tz, new Date(now));
  return (
    <div aria-live="polite" className={cn("flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-sm", error && "opacity-60")}>
      <p className="flex items-start gap-2 font-medium"><CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />{scheduleSummary(s.schedule, tz)}</p>
      <div className="pl-6">
        <p className="text-xs text-muted-foreground">Next runs</p>
        <ol className="mt-1 flex flex-col gap-0.5 tabular-nums">{runs.map((d) => <li key={d.getTime()}><time dateTime={d.toISOString()}>{fmtRun(d, tz)}</time></li>)}</ol>
      </div>
    </div>
  );
}

interface Props { f: JobForm; set: <K extends keyof JobForm>(k: K, v: JobForm[K]) => void; errors: FieldErrors; tz: string; now: number; editing?: boolean }

/** Section 2: Schedule (presets or a cron line) or Loop, with a summary and the next run times always in view. */
export function WhenSection({ f, set, errors, tz, now, editing }: Props) {
  const toggleDay = (d: number) => set("days", f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d].sort((a, b) => a - b));
  const timed = f.preset === "daily" || f.preset === "weekdays" || f.preset === "weekly";
  const whenErr = { id: fieldIds("job-when").error, text: errors.when };
  return (
    <Section n={2} title="When" id="job-when-h">
      <div className="flex flex-col gap-1.5">
        {f.type !== "telegram" && (
          <Segmented name="job-type" label="Job type" value={f.type} onChange={(v) => set("type", v)}
            options={[{ id: "schedule", label: "Schedule", icon: <CalendarClock aria-hidden className="size-4" /> }, { id: "loop", label: "Loop", icon: <Repeat aria-hidden className="size-4" /> }]} />
        )}
        <p className="text-xs text-muted-foreground">{TYPE_HELP[f.type]}</p>
      </div>
      {f.type !== "loop" ? (
        <>
          <Segmented name="job-preset" label="Repeat" value={f.preset} onChange={(v) => set("preset", v)} options={PRESETS} />
          {f.preset === "weekly" && (
            <div role="group" aria-label="Days" className="flex flex-wrap gap-1.5">
              {WEEKDAY_SHORT.map((d, i) => (
                <button key={d} type="button" aria-pressed={f.days.includes(i)} onClick={() => toggleDay(i)}
                  className="min-h-11 min-w-11 rounded-md border text-sm outline-hidden aria-pressed:border-tone-info-border aria-pressed:bg-tone-info-bg aria-pressed:text-tone-info-fg focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 sm:min-w-12">{d}</button>
              ))}
            </div>
          )}
          {timed && (
            <Field id="job-at" label="Time" hint={`Your time (${tz}).`}>
              <input id="job-at" type="time" value={f.at} onChange={(e) => set("at", e.target.value)} className={`${INPUT} w-40`} aria-describedby={errors.when ? whenErr.id : fieldIds("job-at").hint} />
            </Field>
          )}
          {f.preset === "hourly" && (
            <Field id="job-hours" label="Every" hint="Whole hours, 1 to 24.">
              <span className="flex items-center gap-2">
                <input id="job-hours" type="number" inputMode="numeric" min={1} max={24} step={1} value={f.hours} onChange={(e) => set("hours", e.target.value)} className={`${INPUT} w-24 tabular-nums`} aria-invalid={!!errors.when || undefined} />
                <span className="text-sm text-muted-foreground">{f.hours === "1" ? "hour" : "hours"}</span>
              </span>
            </Field>
          )}
          {f.preset === "custom" && (
            <Field id="job-cron" label="Cron line" hint={<>minute hour day month weekday, such as <code className="font-mono">30 9 * * 1-5</code> or <code className="font-mono">*/30 * * * *</code>.</>}>
              <input id="job-cron" value={f.cron} onChange={(e) => set("cron", e.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off"
                aria-invalid={!!errors.when || undefined} aria-describedby={errors.when ? whenErr.id : fieldIds("job-cron").hint} className={`${INPUT} font-mono`} />
            </Field>
          )}
          {errors.when && <p id={whenErr.id} className="flex items-start gap-1.5 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{whenErr.text}</p>}
          <Preview f={f} tz={tz} now={now} error={errors.when} />
        </>
      ) : (
        <>
          <Field id="job-check" label={<>Check command <span className="font-normal text-muted-foreground">(optional)</span></>} error={errors.checkCmd}
            hint={f.checkCmd.trim() ? "Runs in the project after each run; exit code 0 ends the job." : "With no check command, the loop stops only at its max runs."}>
            <input id="job-check" value={f.checkCmd} onChange={(e) => set("checkCmd", e.target.value)} placeholder="bun test" spellCheck={false} autoCapitalize="off"
              aria-invalid={!!errors.checkCmd || undefined} className={`${INPUT} font-mono`} />
          </Field>
          <Field id="job-gap" label="Gap between runs" error={errors.gap} hint={`Minutes after one run ends before the next starts; at least ${MIN_GAP_MIN}.`}>
            <span className="flex items-center gap-2">
              <input id="job-gap" type="number" inputMode="numeric" min={MIN_GAP_MIN} step={1} value={f.gap} onChange={(e) => set("gap", e.target.value)} aria-invalid={!!errors.gap || undefined} className={`${INPUT} w-24 tabular-nums`} />
              <span className="text-sm text-muted-foreground">min</span>
            </span>
          </Field>
          <p className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm"><Repeat aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {editing ? "Each run starts" : "The first run starts as soon as you create the job, then each one"} {f.gap || "?"} min after the previous one ends{f.checkCmd.trim() ? <>, until <code className="font-mono">{f.checkCmd.trim()}</code> passes</> : ""}.</p>
        </>
      )}
    </Section>
  );
}
