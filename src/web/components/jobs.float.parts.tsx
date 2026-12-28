import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { COULDNT } from "@/lib/error.copy.ts";
import { fmtDuration } from "@/lib/format.ts";
import type { JobRun } from "@/lib/jobs.client.ts";
import { words } from "../../lang/lang.ts";

// What the dock and the opening Jobs panel show of jobs; the panel's list itself (jobs.float.list.tsx) is downloaded when needed.

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const SAY = words(
  {
    under: "under 1m", dueNow: "due now", in: (span: string) => `in ${span}`, workingNow: (span: string) => `Working now · ${span}`,
    loading: "Loading jobs", load: "load the jobs", retry: "Retry",
  },
  {
    under: "kurang dari 1 mnt", dueNow: "sekarang waktunya", in: (span) => `${span} lagi`, workingNow: (span) => `Sedang berjalan · ${span}`,
    loading: "Memuat jadwal", load: "memuat jadwal", retry: "Coba lagi",
  },
);

/** A span in plain units: "under 1m", "45m", "1h 20m", "2d 3h". */
export function spanText(ms: number): string {
  if (ms < MIN) return SAY().under;
  if (ms < HOUR) return fmtDuration(ms);
  const [big, small] = ms < DAY ? [HOUR, MIN] as const : [DAY, HOUR] as const;
  const rest = Math.floor((ms % big) / small) * small;
  return rest ? `${fmtDuration(ms)} ${fmtDuration(rest)}` : fmtDuration(ms);
}

/** Countdown to the next run: "in 1h 20m"; "due now" once the time has come; "—" with none. */
export function countdown(iso: string | undefined, now: number): string {
  if (!iso) return "—";
  const ahead = Date.parse(iso) - now;
  return ahead <= 0 ? SAY().dueNow : SAY().in(spanText(ahead));
}

/** How long a running run has been going: "Working now · 3m". */
export const runningFor = (r: JobRun, now: number): string => SAY().workingNow(spanText(Math.max(0, now - Date.parse(r.startedAt))));

/** Grey rows while the jobs load. */
export const JobsLoading = ({ rows = 4 }: { rows?: number }) => <Skeleton label={SAY().loading} rows={rows} className="px-1" />;

/** The jobs could not be read: why, and Retry. */
export function JobsLoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 px-1 text-sm text-tone-danger-fg">
      <span className="min-w-0 break-words">{COULDNT()(SAY().load, message)}</span>
      <Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={retry}>{SAY().retry}</Button>
    </div>
  );
}
