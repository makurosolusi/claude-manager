import type { HistoryOutcome, HistorySession } from "../../browser/browser.history.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { CircleAlert, CircleCheck, CircleSlash } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { hasFace, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { outcomeLabel, placeLabel } from "@/lib/browser.labels.ts";
import { dayGroups, OUTCOME_TONE } from "@/lib/browser.history.view.ts";
import { driverOf, type BrowserDriver } from "@/lib/browser.who.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtDuration, fmtInt, fmtTime, plural } from "@/lib/format.ts";
import { clock } from "@/components/browser.history.timeline.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    requests: (n: number) => plural(n, "failed request"), errors: (n: number) => plural(n, "page error"), loops: (n: number) => `loop stopped ${n}×`,
    noPage: "No page", steps: (n: number) => plural(n, "step"), pictures: (n: number) => plural(n, "picture"), lastActivity: "Last activity",
  },
  {
    requests: (n) => `${fmtInt(n)} permintaan gagal`, errors: (n) => `${fmtInt(n)} error halaman`, loops: (n) => `perulangan dihentikan ${n}×`,
    noPage: "Tanpa halaman", steps: (n) => `${fmtInt(n)} langkah`, pictures: (n) => `${fmtInt(n)} gambar`, lastActivity: "Aktivitas terakhir",
  },
);

/** A listed session: the saved summary plus whether it is open now. */
export type Listed = HistorySession & { live: boolean };
/** The manager fields the History tab reads. */
export type HistoryManager = Pick<ManagerRow, "id" | "callName" | "agent" | "animal" | "cwd">;

/** What went wrong in a session, in a few words: "2 failed requests", "1 page error", "loop stopped 3×"; empty when nothing did. */
export const problems = (s: Pick<HistorySession, "net" | "pageErr" | "loops">): string[] => {
  const t = SAY();
  return [s.net > 0 && t.requests(s.net), s.pageErr > 0 && t.errors(s.pageErr), s.loops > 0 && t.loops(s.loops)].filter((v): v is string => !!v);
};

/** The date-time of a moment in the dashboard's one date format. */
export const whenText = (ts: number): string => fmtTime(new Date(ts).toISOString());

const OUTCOME_ICON = {
  done: <CircleCheck aria-hidden className={cn("size-3", TONE_CLASSES.success.text)} />,
  failed: <CircleAlert aria-hidden className={cn("size-3", TONE_CLASSES.danger.text)} />,
  stopped: <CircleSlash aria-hidden className="size-3 text-muted-foreground" />,
  open: <ActMark act="web" size={12} />,
} satisfies Record<HistoryOutcome, unknown>;

/** How a session ended, as a tinted pill; the word carries the meaning, the icon and colour repeat it. */
export function OutcomePill({ outcome }: { outcome: HistoryOutcome }) {
  return (
    <span data-outcome={outcome} className={cn("inline-flex h-5 flex-none items-center gap-1 rounded-full px-2 text-[11px] font-semibold tracking-wide uppercase", TONE_CLASSES[OUTCOME_TONE[outcome]].badge)}>
      {OUTCOME_ICON[outcome]}{outcomeLabel(outcome)}
    </span>
  );
}

/** The driver's animal and call name, with its project when known. */
export function DriverName({ driver, className }: { driver: BrowserDriver; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      {hasFace(driver.animal) ? <ManagerAvatar animal={driver.animal} call={driver.call} name size={18} /> : <span className="truncate font-medium">{driver.call}</span>}
      {driver.project && <span className="truncate font-normal text-muted-foreground">· {driver.project}</span>}
    </span>
  );
}

interface ListProps { sessions: readonly Listed[]; managers: readonly HistoryManager[]; openId: string | null; onOpen: (id: string) => void; now: number }

/** The sessions by day, one button each: outcome, driver, first place, last-activity time (the day groups and order follow it), length and step count, and what went wrong. */
export function HistoryList({ sessions, managers, openId, onOpen, now }: ListProps) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-3">
      {dayGroups(sessions, now).map((g) => (
        <section key={g.key} aria-label={g.label} className="flex flex-col gap-1">
          <h3 className="px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{g.label}</h3>
          <ul className="flex flex-col gap-1 overflow-hidden rounded-lg bg-card">
            {g.sessions.map((s) => {
              const bad = problems(s);
              const driver = driverOf(s.by, managers, s.agent);
              const place = placeLabel(s.firstTarget || s.lastTarget) || t.noPage;
              return (
                <li key={s.id}>
                  <button type="button" aria-pressed={openId === s.id} onClick={() => onOpen(s.id)}
                    aria-label={`${driver.call}, ${outcomeLabel(s.outcome)}, ${place}, ${t.steps(s.actions)}, ${fmtDuration(s.durationMs)}`}
                    className="flex min-h-11 w-full min-w-0 flex-col gap-1 px-3 py-2.5 text-left hover:bg-accent/60 aria-pressed:bg-tone-info-bg focus-ring-inset">
                    <span className="flex min-w-0 items-center gap-2 text-sm"><DriverName driver={driver} className="flex-1" /><span className="flex-none text-xs text-muted-foreground tabular-nums" title={t.lastActivity}>{clock(s.lastTs)}</span></span>
                    <span className="flex min-w-0 items-center gap-2"><OutcomePill outcome={s.outcome} /><span className="truncate text-xs text-foreground">{place}</span></span>
                    <span className="text-xs text-muted-foreground tabular-nums">{t.steps(s.actions)} · {fmtDuration(s.durationMs)}{s.thumbs > 0 && ` · ${t.pictures(s.thumbs)}`}</span>
                    {bad.length > 0 && <span className="text-xs font-medium text-tone-danger-fg">{bad.join(" · ")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
