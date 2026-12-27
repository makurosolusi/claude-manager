import { ActMark } from "@/components/act.mark.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { clockOf, SLEEP_REPORT_HREF, timeLeft } from "@/lib/policy.status.ts";
import { SLEEP_NO_END } from "../../policy/policy.sleep.constants.ts";
import type { SleepView } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    saved: (n: number) => `${plural(n, "thing")} saved for you`,
    decisions: (n: number) => `${plural(n, "manager decision")} while you slept`,
    ended: (at: string) => `Sleep ended at ${at}`, until: (at: string) => `Sleeping until ${at}`,
    cantAsk: "Agents still can't ask you until you wake.", endless: "Until you wake it", left: (time: string) => `${time} left`,
    project: "project", report: "View report", waking: "Waking…", wake: "Wake now",
    slept: (from: string, to: string) => `While you slept (${from}–${to}):`,
    wrote: (n: number) => `${plural(n, "session")} wrote a report`, read: "Mark as read",
  },
  {
    saved: (n) => `${fmtInt(n)} hal disimpan untuk Anda`,
    decisions: (n) => `${fmtInt(n)} keputusan manager selama Anda tidur`,
    ended: (at) => `Tidur berakhir pukul ${at}`, until: (at) => `Tidur sampai ${at}`,
    cantAsk: "Agent tetap tidak bisa bertanya kepada Anda sampai Anda bangun.", endless: "Sampai Anda bangunkan", left: (time) => `sisa ${time}`,
    project: "proyek", report: "Lihat laporan", waking: "Membangunkan…", wake: "Bangunkan sekarang",
    slept: (from, to) => `Selama Anda tidur (${from}–${to}):`,
    wrote: (n) => `${fmtInt(n)} sesi menulis laporan`, read: "Tandai sudah dibaca",
  },
);

const projectName = (dir: string) => dir.split("/").filter(Boolean).pop() ?? dir;
const saved = (s: SleepView) => SAY().saved(s.counts.queued);
/** "3 manager decisions while you slept". */
export const managerDecisionsLine = (s: SleepView) => SAY().decisions(s.counts.managerDecisions);
const BTN = "max-sm:min-h-11 max-sm:w-full";
const LINK_CLASSES = () => buttonVariants({ variant: "outline", className: BTN });

/** "Sleeping until 07:00 · 3 things saved for you" (or "Sleep ended at 07:00 · …" once past `until`). */
export const asleepLine = (s: SleepView): string =>
  `${s.state === "expired" ? SAY().ended(clockOf(s.until)) : SAY().until(clockOf(s.until))} · ${saved(s)}`;

/** Asleep or expired: the status line with Wake now (primary) and View report; read-only shows the status only. */
export function SleepActive({ s, writable, busy, onWake }: { s: SleepView; writable: boolean; busy: boolean; onWake: () => void }) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1 text-sm">
        <p className="flex items-start gap-1.5 font-medium"><ActMark act={s.state === "expired" ? "idle" : "asleep"} still className="mt-0.5" /><span role="status" className="min-w-0">{asleepLine(s)}</span></p>
        <p className="mt-1 break-words text-muted-foreground">
          {s.state === "expired" ? t.cantAsk : s.until === SLEEP_NO_END ? t.endless : t.left(timeLeft(s.until))} · {t.project}{" "}
          <ProjectName name={projectName(s.projectDir)} title={s.projectDir} className="max-w-full align-bottom font-mono text-xs" />
        </p>
      </div>
      <a href={SLEEP_REPORT_HREF} className={LINK_CLASSES()}>{t.report}</a>
      {writable && <Button busy={busy && "run"} disabled={busy} onClick={onWake} className={BTN}>{busy ? t.waking : t.wake}</Button>}
    </div>
  );
}

/** A sleep that ended in the last 24 h whose report this viewer hasn't marked read. */
export function SleepEnded({ s, onRead }: { s: SleepView; onRead: () => void }) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-3 rounded-md bg-foreground/[0.04] p-3 sm:flex-row sm:items-center">
      <p className="min-w-0 flex-1 text-sm">
        <ActMark act="idle" still className="mr-1.5 align-[-0.125em]" />
        <span className="font-medium">{t.slept(clockOf(s.since), clockOf(s.endedAt ?? s.until))} {saved(s)}</span>
        <span className="mt-1 block break-words text-muted-foreground">{managerDecisionsLine(s)} · {t.wrote(s.sessions.length)}</span>
      </p>
      <a href={SLEEP_REPORT_HREF} className={LINK_CLASSES()}>{t.report}</a>
      <Button variant="ghost" onClick={onRead} className={BTN}>{t.read}</Button>
    </div>
  );
}
