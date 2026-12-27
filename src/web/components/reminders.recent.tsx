import { Bell, BellRing, Check, History } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { PanelSection } from "@/components/panel.section.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { useApi } from "@/lib/api.client.ts";
import { CHIP_FILL, CHIP_PRESSED } from "@/lib/chip.style.ts";
import { cn } from "@/lib/cn.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { fmtTime } from "@/lib/format.ts";
import { NOW_TICK_MS, SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { QUICK_EXAMPLES, QUICK_EXAMPLES_EN, type TimePreset } from "@/lib/reminder.form.model.ts";
import { words } from "../../lang/lang.ts";
import { REMINDER_HISTORY_PATH, type ReminderHistory } from "@/lib/reminders.client.ts";
import { COUNTDOWN_SECONDS_MS, countdown, RECENT_LIMIT, todayLines, type RecentLine } from "@/lib/reminders.recent.ts";
import { splitQuickAdd } from "../../reminders/reminder.time.ts";

const SAY = words(
  {
    quick: "Quick times", nothing: "Nothing to remember right now", line: "Add a reminder above. It shows up here and, if you like, on your phone through Telegram when it is due.",
    earlier: "Earlier today", done: "Done", due: "Due", at: "at", load: (why: string) => couldnt("load today's reminders", why),
  },
  {
    quick: "Waktu cepat", nothing: "Belum ada yang perlu diingat", line: "Tambahkan pengingat di atas. Saat jatuh tempo ia muncul di sini dan, kalau Anda mau, di ponsel lewat Telegram.",
    earlier: "Hari ini sebelumnya", done: "Selesai", due: "Jatuh tempo", at: "pukul", load: (why) => COULDNT("id")("memuat pengingat hari ini", why),
  },
);
const CHIP = cn("focus-ring inline-flex items-center rounded-full px-3 text-meta text-muted-foreground hover:text-accent-foreground min-h-7 max-sm:min-h-touch motion-safe:transition-colors motion-safe:duration-(--motion-press)", CHIP_FILL, CHIP_PRESSED);

/** One-tap times for the add form ("In 1 hour", "Tonight", "Tomorrow 9:00"); `onPick` gets the phrase to put in "When". */
export function QuickTimes({ presets, active, onPick }: { presets: readonly TimePreset[]; active: string; onPick: (phrase: string) => void }) {
  return (
    <ul aria-label={SAY().quick} className="flex flex-wrap gap-1.5">
      {presets.map((p) => (
        <li key={p.id}>
          <button type="button" aria-pressed={active.trim().toLowerCase() === p.phrase} onClick={() => onPick(p.phrase)} className={CHIP}>{p.label}</button>
        </li>
      ))}
    </ul>
  );
}

/** "in 12m 05s" next to a reminder due within a day; ticks each second in the last hour, else each 30 s. */
export function Countdown({ due }: { due: string }) {
  const coarse = useNow();
  const soon = Date.parse(due) - coarse < COUNTDOWN_SECONDS_MS + NOW_TICK_MS; // the coarse clock may lag by one tick
  return soon ? <Ticking due={due} /> : <CountdownText text={countdown(due, coarse)} />;
}
function Ticking({ due }: { due: string }) {
  return <CountdownText text={countdown(due, useNow(SECOND_TICK_MS))} />;
}
function CountdownText({ text }: { text: string | null }) {
  return text ? <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{text}</span> : null;
}

/** The examples as text plus the time phrase, so a tap fills the add form instead of adding a reminder nobody asked for. */
const drafts = (examples: readonly string[]) => examples.map((ex) => {
  const s = splitQuickAdd(ex);
  return { label: ex, text: s.text, when: s.phrase ?? "" };
});
/** The English drafts. */
export const EXAMPLE_DRAFTS = drafts(QUICK_EXAMPLES_EN);

/** Nothing open: what reminders are for, with examples that fill the add form. */
export function RemindersEmpty({ onExample }: { onExample: (text: string, when: string) => void }) {
  return (
    <EmptyState size="compact" icon={Bell} title={SAY().nothing}
      line={SAY().line}
      examples={drafts(QUICK_EXAMPLES).map((d) => ({ label: d.label, onClick: () => onExample(d.text, d.when) }))} />
  );
}

/** Today's due and done reminders, newest first. */
export function EarlierTodayList({ lines }: { lines: readonly RecentLine[] }) {
  if (!lines.length) return null;
  return (
    <PanelSection icon={History} title={SAY().earlier} count={lines.length} collapsible>
      <ul className="flex flex-col">
        {lines.map((l) => (
          <li key={l.id} data-recent={l.id} className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-sm">
            {l.kind === "done"
              ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-tone-success-fg" />
              : <BellRing aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <p className={l.kind === "done" ? "break-words text-muted-foreground line-through decoration-muted-foreground/50" : "break-words"}>{l.text}</p>
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span>{l.kind === "done" ? SAY().done : SAY().due} {SAY().at} <time dateTime={l.at} title={fmtTime(l.at)}>{clock(l.at)}</time> · <RelativeTime iso={l.at} /></span>
              </p>
            </div>
          </li>
        ))}
      </ul>
    </PanelSection>
  );
}

const clock = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

/** "Earlier today", read from the reminder history (one short page) only while the panel is open. */
export function EarlierToday({ tick }: { tick: number }) {
  const now = useNow();
  const h = useApi<ReminderHistory>(REMINDER_HISTORY_PATH, { limit: RECENT_LIMIT }, tick);
  if (h.error && !h.data) return <p role="alert" className="px-1 text-xs text-muted-foreground">{SAY().load(h.error.message)}</p>;
  return <EarlierTodayList lines={todayLines(h.data?.items ?? [], now)} />;
}
