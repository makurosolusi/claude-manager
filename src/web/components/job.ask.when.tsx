import { CalendarClock, Check, ChevronDown, CircleAlert, Plus, X } from "lucide-react";
import { INPUT } from "@/components/job.field.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { scheduleFrom, WHEN_KINDS, type WhenEdit, type WhenKind } from "@/lib/job.ask.ts";
import { tomorrowKey, whenText } from "@/lib/job.when.words.ts";
import { weekdayShort } from "@/lib/job.schedule.ts";
import { words } from "../../lang/lang.ts";
import { ASK_MORE_TIMES_MAX, MIN_EVERY_MIN } from "../../jobs/job.limits.ts";

const SAY = words(
  {
    when: "When", time: "Time", more: "Add a time", drop: "Remove this time", days: "Days", monthDay: "Date of the month", date: "Date", minutes: "Minutes between runs", fix: "Set when",
    kind: { daily: "Every day", weekdays: "Working days", days: "Chosen days", monthly: "A date each month", once: "Once", every: "Every few minutes or hours" } satisfies Record<WhenKind, string>,
  },
  {
    when: "Kapan", time: "Jam", more: "jam lain", drop: "Hapus jam ini", days: "Hari", monthDay: "Tanggal tiap bulan", date: "Tanggal", minutes: "Jeda dalam menit", fix: "Atur waktunya",
    kind: { daily: "Setiap hari", weekdays: "Hari kerja", days: "Hari pilihan", monthly: "Tanggal tertentu tiap bulan", once: "Sekali saja", every: "Setiap beberapa menit atau jam" },
  },
);

export const CHIP = "max-w-full justify-start max-sm:min-h-11";
export const OPTION = "w-full justify-start max-sm:min-h-11";
const DAYS = [1, 2, 3, 4, 5, 6, 0];
const DEFAULT_MORE = "17:00";

/** The "when" chip and its popover. Every change stays on the card; nothing is read again. */
export function WhenChip({ when, tz, onChange }: { when: WhenEdit; tz: string; onChange: (w: WhenEdit) => void }) {
  const t = SAY();
  const out = scheduleFrom(when, tz);
  const set = (part: Partial<WhenEdit>) => onChange({ ...when, ...part });
  const timed = when.kind !== "every";
  return (
    <Popover label={t.when} trigger={(p) => (
      <Button type="button" variant="outline" size="sm" className={CHIP} {...p}>
        <CalendarClock aria-hidden /><span className="truncate">{"schedule" in out ? whenText(out.schedule) : t.fix}</span><ChevronDown aria-hidden />
      </Button>
    )}>
      <div className="flex w-72 max-w-full flex-col gap-3 p-3">
        <div role="radiogroup" aria-label={t.when} className="flex flex-col">
          {WHEN_KINDS.map((k) => (
            <Button key={k} type="button" variant="ghost" size="sm" role="radio" aria-checked={when.kind === k} className={OPTION} onClick={() => set({ kind: k })}>
              <Check aria-hidden className={when.kind === k ? "" : "invisible"} />{t.kind[k]}
            </Button>
          ))}
        </div>
        {when.kind === "days" && (
          <div role="group" aria-label={t.days} className="flex flex-wrap gap-1.5">
            {DAYS.map((d) => {
              const on = when.days.includes(d);
              return <Button key={d} type="button" size="sm" variant={on ? "default" : "outline"} aria-pressed={on} className="max-sm:min-h-11 max-sm:min-w-11" onClick={() => set({ days: on ? when.days.filter((x) => x !== d) : [...when.days, d] })}>{weekdayShort()[d]}</Button>;
            })}
          </div>
        )}
        {when.kind === "monthly" && <label className="flex flex-col gap-1 text-sm">{t.monthDay}<input type="number" min={1} max={31} value={when.monthDay} onChange={(e) => set({ monthDay: e.target.value })} className={INPUT} /></label>}
        {when.kind === "once" && <label className="flex flex-col gap-1 text-sm">{t.date}<input type="date" min={tomorrowKey(tz, new Date(Date.now() - 86_400_000))} value={when.on} onChange={(e) => set({ on: e.target.value })} className={INPUT} /></label>}
        {when.kind === "every" && <label className="flex flex-col gap-1 text-sm">{t.minutes}<input type="number" min={MIN_EVERY_MIN} value={when.every} onChange={(e) => set({ every: e.target.value })} className={INPUT} /></label>}
        {timed && (
          <div className="flex flex-col gap-1.5">
            <input type="time" aria-label={t.time} value={when.at} onChange={(e) => set({ at: e.target.value })} className={INPUT} />
            {when.kind !== "once" && when.more.map((at, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <input type="time" aria-label={`${t.time} ${i + 2}`} value={at} onChange={(e) => set({ more: when.more.map((x, n) => (n === i ? e.target.value : x)) })} className={INPUT} />
                <Button type="button" variant="ghost" size="icon" className="max-sm:size-11" aria-label={t.drop} onClick={() => set({ more: when.more.filter((_, n) => n !== i) })}><X aria-hidden /></Button>
              </div>
            ))}
            {when.kind !== "once" && when.more.length < ASK_MORE_TIMES_MAX && <Button type="button" variant="ghost" size="sm" className={OPTION} onClick={() => set({ more: [...when.more, DEFAULT_MORE] })}><Plus aria-hidden />{t.more}</Button>}
          </div>
        )}
        {"error" in out && <p role="alert" className="flex items-start gap-1.5 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{out.error}</p>}
      </div>
    </Popover>
  );
}
