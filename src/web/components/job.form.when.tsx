import type { ReactNode } from "react";
import { CalendarClock, CircleAlert, Repeat } from "lucide-react";
import { Field, fieldIds, INPUT, Section } from "@/components/job.field.tsx";
import { cn } from "@/lib/cn.ts";
import type { FieldErrors, JobForm } from "@/lib/job.form.model.ts";
import { fmtRun, nextRuns, PRESETS, scheduleOf, scheduleSummary, WEEKDAY_SHORT } from "@/lib/job.schedule.ts";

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

interface Props { n?: number; f: JobForm; set: <K extends keyof JobForm>(k: K, v: JobForm[K]) => void; errors: FieldErrors; tz: string; now: number }

/** The simple choices; the cron line is chosen under Advanced (job.form.advanced.tsx). */
const SIMPLE = PRESETS.filter((p) => p.id !== "custom");

/** The last step: how often and at what time, with a summary and the next run times always in view. A cron line or a loop is set under Advanced; this says so. */
export function WhenSection({ n = 3, f, set, errors, tz, now }: Props) {
  const toggleDay = (d: number) => set("days", f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d].sort((a, b) => a - b));
  const timed = f.preset === "daily" || f.preset === "weekdays" || f.preset === "weekly";
  const whenErr = { id: fieldIds("job-when").error, text: errors.when };
  if (f.type === "loop") return (
    <Section n={n} title="When" id="job-when-h">
      <p className="flex items-start gap-2 text-sm"><Repeat aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />Again and again, with a short gap. Set under Advanced.</p>
    </Section>
  );
  return (
    <Section n={n} title="When" id="job-when-h">
      <Segmented name="job-preset" label="Repeat" value={f.preset} onChange={(v) => set("preset", v)} options={SIMPLE} />
      {f.preset === "custom" && <p className="text-sm text-muted-foreground">These times come from the cron line under Advanced.</p>}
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
      {errors.when && f.preset !== "custom" && <p id={whenErr.id} className="flex items-start gap-1.5 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{whenErr.text}</p>}
      <Preview f={f} tz={tz} now={now} error={errors.when} />
    </Section>
  );
}
