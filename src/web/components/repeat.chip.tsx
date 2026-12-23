import { words } from "../../lang/lang.ts";
import { useApi } from "@/lib/api.client.ts";
import { EMPTY_FORM, jobBody } from "@/lib/job.form.model.ts";
import { browserTimeZone } from "@/lib/job.schedule.ts";
import { JOBS_PATH, writeJob } from "@/lib/jobs.client.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";
import { BRIEF_MAX, CAP_CEILINGS, DAY_MS, MAX_EXPIRY_DAYS } from "../../jobs/job.limits.ts";

/** How a reminder repeats; "once" is the plain reminder. */
export type Repeat = "once" | "hourly" | "daily" | "weekly";
const SAY = words(
  { once: "Once", hourly: "Every hour", daily: "Every day", weekly: "Every week", repeat: "Repeat" },
  { once: "Sekali", hourly: "Tiap jam", daily: "Tiap hari", weekly: "Tiap minggu", repeat: "Ulangi" },
);
export const REPEATS: readonly { id: Repeat; label: string }[] = (["once", "hourly", "daily", "weekly"] as const)
  .map((id) => ({ id, get label() { return SAY()[id]; } }));
export const REPEAT_PREFIX = "Repeating reminder: ";
const HOUR_MS = 3_600_000;
const pad =(n: number) => String(n).padStart(2, "0");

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
  return jobBody({ ...EMPTY_FORM, type: "telegram", project, brief: repeatBrief(text), preset, hours: "1", at: `${pad(first.getHours())}:${pad(first.getMinutes())}`, days: [first.getDay()],
    // A repeat has to keep going: the most runs and the longest life a job may have, not the form's 20 runs and 7 days.
    maxRuns: String(CAP_CEILINGS.maxRuns), expiresDays: String(MAX_EXPIRY_DAYS) }, tz, now);
}

const REPEAT_WORDS: Record<Exclude<Repeat, "once">, string> = { hourly: "every hour", daily: "every day", weekly: "every week" };
const INTERVAL_MS: Record<Exclude<Repeat, "once">, number> = { hourly: HOUR_MS, daily: DAY_MS, weekly: 7 * DAY_MS };
/** When the last message goes out: the sooner of the job's expiry and its run cap (`first` is run 1). */
export const repeatEnds = (r: Exclude<Repeat, "once">, first: Date, now: number): Date =>
  new Date(Math.min(now + MAX_EXPIRY_DAYS * DAY_MS, first.getTime() + (CAP_CEILINGS.maxRuns - 1) * INTERVAL_MS[r]));
/** "Repeating reminder added (every day, until 19 Mar)". */
export const repeatedNote = (r: Exclude<Repeat, "once">, first: Date, now: number): string =>
  `Repeating reminder added (${REPEAT_WORDS[r]}, until ${repeatEnds(r, first, now).toLocaleDateString("en-GB", { day: "numeric", month: "short" })})`;

/**
 * Makes a reminder repeat: `project` is the newest project folder (a Telegram message is only filed under one), or
 * undefined while unknown, when Repeat stays hidden. `create` resolves with the success note (it says when the repeat ends) and the job's id, or rejects with the reason.
 */
export function useRepeatJob(): { project: string | undefined; create: (r: Exclude<Repeat, "once">, text: string, due: string) => Promise<{ note: string; id: string }> } {
  const project = useApi<ClaudeProject[]>("/api/claude/projects").data?.[0]?.cwd;
  const create = async (r: Exclude<Repeat, "once">, text: string, due: string) => {
    if (!project) throw new Error("no project to file it under");
    const first = new Date(due);
    if (Number.isNaN(first.getTime())) throw new Error("pick a time to repeat from");
    const now = Date.now();
    const { job } = await writeJob("POST", JOBS_PATH, repeatJobBody(r, text, project, first, browserTimeZone(), now));
    return { note: repeatedNote(r, first, now), id: job.id };
  };
  return { project, create };
}

/** "Once · Every hour · Every day · Every week": one choice, Once by default; 44px targets below sm and it wraps instead of overflowing. */
export function RepeatChip({ value, onChange }: { value: Repeat; onChange: (r: Repeat) => void }) {
  return (
    <ul aria-label={SAY().repeat} className="flex flex-wrap gap-1.5">
      {REPEATS.map((r) => (
        <li key={r.id}>
          <button type="button" aria-pressed={value === r.id} onClick={() => onChange(r.id)}
            className="focus-ring inline-flex items-center rounded-full border bg-background px-3 text-meta text-muted-foreground hover:bg-accent hover:text-accent-foreground min-h-7 max-sm:min-h-touch aria-pressed:border-tone-info-border aria-pressed:bg-tone-info-bg aria-pressed:text-tone-info-fg motion-safe:transition-colors motion-safe:duration-(--motion-press)">{r.label}</button>
        </li>
      ))}
    </ul>
  );
}
