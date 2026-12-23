import { Minus, Plus } from "lucide-react";
import { Field, INPUT } from "@/components/job.field.tsx";
import { limitsFor, worstCase, type FieldErrors, type JobForm, type LimitKey } from "@/lib/job.form.model.ts";

const STEP_BTN = "inline-flex size-11 shrink-0 items-center justify-center rounded-md border text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-40 sm:size-9";

/** `v` moved by `dir` steps, clamped to [min, max] and rounded to the step's decimals; a blank or bad value starts from min. */
export function stepValue(v: string, dir: 1 | -1, l: { min: number; max: number; step: number }): string {
  const n = Number(v);
  const base = v.trim() === "" || Number.isNaN(n) ? l.min - dir * l.step : n;
  const next = Math.min(l.max, Math.max(l.min, base + dir * l.step));
  const dp = (String(l.step).split(".")[1] ?? "").length;
  return String(Number(next.toFixed(Math.max(dp, 2))));
}

interface Props { f: JobForm; set: <K extends keyof JobForm>(k: K, v: JobForm[K]) => void; errors: FieldErrors }

/** The host-enforced caps, inside Advanced. */
export function LimitsFields({ f, set, errors }: Props) {
  const worst = worstCase(f);
  const shown = limitsFor(f.type);
  return (
      <div role="group" aria-labelledby="job-limits-h" className="flex flex-col gap-4">
        <h4 id="job-limits-h" className="text-sm font-medium">Limits</h4>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {shown.map((l) => {
            const id = `job-${l.key}`;
            const v = f[l.key as LimitKey];
            return (
              <Field key={l.key} id={id} label={l.label} error={errors[l.key]} hint={`${l.min} to ${l.max}.`}>
                <span className="flex items-center gap-1.5">
                  <button type="button" className={STEP_BTN} aria-label={`Decrease ${l.label.toLowerCase()}`} disabled={Number(v) <= l.min} onClick={() => set(l.key, stepValue(v, -1, l))}><Minus aria-hidden className="size-4" /></button>
                  <span className="relative min-w-0 flex-1">
                    {l.key === "usdPerDay" && <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">$</span>}
                    <input id={id} type="number" inputMode={l.whole ? "numeric" : "decimal"} min={l.min} max={l.max} step={l.whole ? 1 : "any"} value={v}
                      onChange={(e) => set(l.key, e.target.value)} aria-invalid={!!errors[l.key] || undefined}
                      className={`${INPUT} pr-16 tabular-nums ${l.key === "usdPerDay" ? "pl-6" : ""}`} />
                    <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">{l.unit}</span>
                  </span>
                  <button type="button" className={STEP_BTN} aria-label={`Increase ${l.label.toLowerCase()}`} disabled={Number(v) >= l.max} onClick={() => set(l.key, stepValue(v, 1, l))}><Plus aria-hidden className="size-4" /></button>
                </span>
              </Field>
            );
          })}
        </div>
        <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
          {worst !== null && f.type !== "telegram" && <>Worst case: <strong className="font-medium text-foreground">${f.usdPerDay}/day</strong>, at most <strong className="font-medium text-foreground tabular-nums">${worst.toFixed(2)}</strong> over the {f.expiresDays} days until the job expires. </>}
          The host pauses the job when a limit is hit. Runs never push or deploy.
        </p>
      </div>
  );
}
