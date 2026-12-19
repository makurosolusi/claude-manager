import { useApi } from "@/lib/api.client.ts";
import { EMPTY_FORM, jobBody } from "@/lib/job.form.model.ts";
import { browserTimeZone } from "@/lib/job.schedule.ts";
import { JOBS_PATH, writeJob } from "@/lib/jobs.client.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";
import { BRIEF_MAX } from "../../jobs/job.limits.ts";

/** How a reminder repeats; "once" is the plain reminder. */
export type Repeat = "once" | "hourly" | "daily" | "weekly";
export const REPEATS: readonly { id: Repeat; label: string }[] = [
  { id: "once", label: "Once" }, { id: "hourly", label: "Every hour" }, { id: "daily", label: "Every day" }, { id: "weekly", label: "Every week" },
];
export const REPEAT_PREFIX = "Repeating reminder: ";
const pad = (n: number) => String(n).padStart(2, "0");

/** The text a repeating reminder sends, labelled so the job list reads as a repeating reminder. */
export const repeatBrief = (text: string): string => `${REPEAT_PREFIX}${text.trim()}`.slice(0, BRIEF_MAX);
/** True for a job brief made by a repeating reminder. */
export const isRepeating = (brief: string): boolean => brief.startsWith(REPEAT_PREFIX);

/**
 * The POST /api/jobs body for a repeating reminder: a telegram job (the only repeat mechanism) that sends the text.
 * Daily and weekly run at the clock time of `first` (weekly on its weekday); hourly runs every hour.
 */
export function repeatJobBody(repeat: Exclude<Repeat, "once">, text: string, project: string, first: Date, tz: string, now?: number): Record<string, unknown> {
  const preset = repeat === "hourly" ? "hourly" : repeat === "daily" ? "daily" : "weekly";
  return jobBody({ ...EMPTY_FORM, type: "telegram", project, brief: repeatBrief(text), preset, hours: "1", at: `${pad(first.getHours())}:${pad(first.getMinutes())}`, days: [first.getDay()] }, tz, now);
}

const REPEAT_WORDS: Record<Exclude<Repeat, "once">, string> = { hourly: "every hour", daily: "every day", weekly: "every week" };
/** "Repeating reminder added (every day)". */
export const repeatedNote = (r: Exclude<Repeat, "once">): string => `Repeating reminder added (${REPEAT_WORDS[r]})`;

/**
 * Makes a reminder repeat: `project` is the newest project folder (a Telegram message is only filed under one), or
 * undefined while unknown, when Repeat stays hidden. `create` rejects with the reason; the caller shows it.
 */
export function useRepeatJob(): { project: string | undefined; create: (r: Exclude<Repeat, "once">, text: string, due: string) => Promise<void> } {
  const project = useApi<ClaudeProject[]>("/api/claude/projects").data?.[0]?.cwd;
  const create = async (r: Exclude<Repeat, "once">, text: string, due: string) => {
    if (!project) throw new Error("no project to file it under");
    const first = new Date(due);
    if (Number.isNaN(first.getTime())) throw new Error("pick a time to repeat from");
    await writeJob("POST", JOBS_PATH, repeatJobBody(r, text, project, first, browserTimeZone()));
  };
  return { project, create };
}

/** "Once · Every hour · Every day · Every week": one choice, Once by default; 44px targets below sm and it wraps instead of overflowing. */
export function RepeatChip({ value, onChange }: { value: Repeat; onChange: (r: Repeat) => void }) {
  return (
    <ul aria-label="Repeat" className="flex flex-wrap gap-1.5">
      {REPEATS.map((r) => (
        <li key={r.id}>
          <button type="button" aria-pressed={value === r.id} onClick={() => onChange(r.id)}
            className="focus-ring inline-flex items-center rounded-full border bg-background px-3 text-meta text-muted-foreground hover:bg-accent hover:text-accent-foreground min-h-7 max-sm:min-h-touch aria-pressed:border-primary aria-pressed:text-foreground motion-safe:transition-colors motion-safe:duration-(--motion-press)">{r.label}</button>
        </li>
      ))}
    </ul>
  );
}
