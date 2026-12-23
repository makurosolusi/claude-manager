import { ChevronRight, Repeat } from "lucide-react";
import { Field, fieldIds, INPUT } from "@/components/job.field.tsx";
import { LimitsFields } from "@/components/job.form.limits.tsx";
import { Segmented } from "@/components/job.form.when.tsx";
import { EMPTY_FORM, limitsFor, limitsSummary, type FieldErrors, type JobForm } from "@/lib/job.form.model.ts";
import { MIN_GAP_MIN } from "../../jobs/job.limits.ts";
import { words } from "../../lang/lang.ts";

/** How a job repeats: at the times of step When, by a cron line, or again and again. */
export type Way = "times" | "cron" | "loop";
export const wayOf = (f: Pick<JobForm, "type" | "preset">): Way => (f.type === "loop" ? "loop" : f.preset === "custom" ? "cron" : "times");

const SAY = words(
  {
    help: {
      times: "Runs at the times you chose above.", cron: "Runs by the cron line below, for times the choices above do not have.",
      loop: "Runs again and again with a short gap, until the check command passes or a limit stops it.",
    } satisfies Record<Way, string>,
    advanced: "Advanced", needsFix: "Needs a fix", how: "How it repeats", times: "At set times", cron: "Cron line", loop: "Loop",
    cronHint: "minute hour day month weekday, such as", or: "or", check: "Check command", optional: "(optional)",
    checkOn: "Runs in the project after each run; exit code 0 ends the job.", checkOff: "With no check command, the loop stops only at its max runs.",
    gap: "Gap between runs", gapHint: (min: number) => `Minutes after one run ends before the next starts; at least ${min}.`, min: "min",
    eachStarts: "Each run starts", firstStarts: "The first run starts as soon as you create the job, then each one",
    after: (gap: string) => `${gap} min after the previous one ends`, until: ", until", passes: "passes", example: "bun test",
  },
  {
    help: {
      times: "Berjalan pada waktu yang Anda pilih di atas.", cron: "Berjalan menurut baris cron di bawah, untuk waktu yang tidak ada di pilihan di atas.",
      loop: "Berjalan berulang dengan selang pendek, sampai perintah cek lolos atau sebuah batas menghentikannya.",
    },
    advanced: "Lanjutan", needsFix: "Perlu diperbaiki", how: "Cara mengulang", times: "Pada waktu tertentu", cron: "Baris cron", loop: "Berulang",
    cronHint: "menit jam tanggal bulan hari, misalnya", or: "atau", check: "Perintah cek", optional: "(opsional)",
    checkOn: "Dijalankan di proyek setelah tiap putaran; kode keluar 0 mengakhiri jadwal.", checkOff: "Tanpa perintah cek, putaran hanya berhenti di batas maksimal.",
    gap: "Selang antar putaran", gapHint: (min) => `Menit dari satu putaran selesai sampai berikutnya mulai; minimal ${min}.`, min: "mnt",
    eachStarts: "Tiap putaran mulai", firstStarts: "Putaran pertama mulai begitu jadwal dibuat, lalu tiap putaran mulai",
    after: (gap) => `${gap} mnt setelah yang sebelumnya selesai`, until: ", sampai", passes: "lolos", example: "bun test",
  },
);

interface Props { f: JobForm; set: <K extends keyof JobForm>(k: K, v: JobForm[K]) => void; errors: FieldErrors; open: boolean; onToggle: (open: boolean) => void; editing?: boolean }

/** Below the steps, folded: a cron line, a loop, and the limits the host enforces. */
export function AdvancedSection({ f, set, errors, open, onToggle, editing }: Props) {
  const way = wayOf(f);
  const bad = limitsFor(f.type).some((l) => errors[l.key]) || (way === "cron" && !!errors.when) || (way === "loop" && !!(errors.checkCmd || errors.gap));
  const pick = (w: Way) => {
    if (f.type !== "telegram") set("type", w === "loop" ? "loop" : "schedule");
    if (w === "cron") set("preset", "custom");
    else if (w === "times" && f.preset === "custom") set("preset", EMPTY_FORM.preset);
  };
  const t = SAY();
  return (
    <section aria-label={t.advanced}className="flex flex-col gap-4 px-4 py-4 sm:px-6">
      <button type="button" aria-expanded={open} aria-controls="job-advanced" onClick={() => onToggle(!open)}
        className="-mx-2 flex min-h-11 items-center gap-2 rounded-md px-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <ChevronRight aria-hidden className={`size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        <span className="font-medium">{t.advanced}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">{limitsSummary(f)}</span>
        {bad && !open && <span className="text-xs text-tone-danger-fg">{t.needsFix}</span>}
      </button>
      <div id="job-advanced" hidden={!open} className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <Segmented<Way> name="job-way" label={t.how} value={way} onChange={pick}
            options={[{ id: "times", label: t.times }, { id: "cron", label: t.cron }, ...(f.type === "telegram" ? [] : [{ id: "loop" as const, label: t.loop }])]} />
          <p className="text-xs text-muted-foreground">{t.help[way]}</p>
        </div>
        {way === "cron" && (
          <Field id="job-cron" label={t.cron} error={errors.when} hint={<>{t.cronHint} <code className="font-mono">30 9 * * 1-5</code> {t.or} <code className="font-mono">*/30 * * * *</code>.</>}>
            <input id="job-cron" value={f.cron} onChange={(e) => set("cron", e.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off"
              aria-invalid={!!errors.when || undefined} aria-describedby={errors.when ? fieldIds("job-cron").error : fieldIds("job-cron").hint} className={`${INPUT} font-mono`} />
          </Field>
        )}
        {way === "loop" && (
          <>
            <Field id="job-check" label={<>{t.check} <span className="font-normal text-muted-foreground">{t.optional}</span></>} error={errors.checkCmd}
              hint={f.checkCmd.trim() ? t.checkOn : t.checkOff}>
              <input id="job-check" value={f.checkCmd} onChange={(e) => set("checkCmd", e.target.value)} placeholder={t.example} spellCheck={false} autoCapitalize="off"
                aria-invalid={!!errors.checkCmd || undefined} className={`${INPUT} font-mono`} />
            </Field>
            <Field id="job-gap" label={t.gap} error={errors.gap} hint={t.gapHint(MIN_GAP_MIN)}>
              <span className="flex items-center gap-2">
                <input id="job-gap" type="number" inputMode="numeric" min={MIN_GAP_MIN} step={1} value={f.gap} onChange={(e) => set("gap", e.target.value)} aria-invalid={!!errors.gap || undefined} className={`${INPUT} w-24 tabular-nums`} />
                <span className="text-sm text-muted-foreground">{t.min}</span>
              </span>
            </Field>
            <p className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm"><Repeat aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {editing ? t.eachStarts : t.firstStarts} {t.after(f.gap || "?")}{f.checkCmd.trim() ? <>{t.until} <code className="font-mono">{f.checkCmd.trim()}</code> {t.passes}</> : ""}.</p>
          </>
        )}
        <LimitsFields f={f} set={set} errors={errors} />
      </div>
    </section>
  );
}
