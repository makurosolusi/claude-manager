import { useCallback, useEffect, useRef, useState } from "react";
import type { ScheduleSuggestion, Suggestion, SuggestionAct } from "../../habits/habits.types.ts";
import type { JobDone } from "@/components/job.form.tsx";
import { Sparkles, TriangleAlert } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { JobToast } from "@/components/job.toast.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { getJson } from "@/lib/api.client.ts";
import type { JobForm } from "@/lib/job.form.model.ts";
import { call } from "@/lib/managers.client.ts";
import { COULDNT, failOf, useDockRead } from "@/lib/workspace.dock.read.ts";
import { dockTitles, type DockCardId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

// The one quiet suggestion at the top of the Overview. The host picks it (at most one new one a week, none twice); it is no "Needs you"
// item, carries no number and makes no sound.

const JobSheet = lazyPage("JobSheet", () => import("@/components/job.form.tsx").then((m) => m.JobSheet), { quiet: true });
const HABITS_PATH = "/api/habits";
const HABITS_POLL_MS = 5 * 60_000;

const SAY = words(
  {
    days: { d0: "Sunday", d1: "Monday", d2: "Tuesday", d3: "Wednesday", d4: "Thursday", d5: "Friday", d6: "Saturday" },
    daily: "every day", weekdays: "every weekday", weekly: (day: string) => `every ${day}`,
    ask: (title: string, every: string) => `You ask for “${title}” ${every}. Make it a schedule?`, make: "Make it a schedule",
    unused: (widget: string) => `You have not opened ${widget} here in 30 days of use. Hide it?`, hide: "Hide it",
    region: "Suggestion", no: "No thanks", save: "save your answer", never: "This will not be suggested again.",
    hidden: (widget: string) => `${widget} is hidden. Customize widgets shows it again.`,
  },
  {
    days: { d0: "Minggu", d1: "Senin", d2: "Selasa", d3: "Rabu", d4: "Kamis", d5: "Jumat", d6: "Sabtu" },
    daily: "setiap hari", weekdays: "setiap hari kerja", weekly: (day) => `setiap hari ${day}`,
    ask: (title, every) => `Anda meminta “${title}” ${every}. Jadikan jadwal?`, make: "Jadikan jadwal",
    unused: (widget) => `${widget} belum pernah dibuka di sini selama 30 hari pemakaian. Sembunyikan?`, hide: "Sembunyikan",
    region: "Saran", no: "Tidak, terima kasih", save: "menyimpan jawaban Anda", never: "Ini tidak akan disarankan lagi.",
    hidden: (widget) => `${widget} disembunyikan. Buka Atur widget untuk menampilkannya lagi.`,
  },
);

/** The line's words. A request is quoted: it is his old text. */
export function suggestionWords(s: Suggestion): { text: string; yes: string } {
  const t = SAY();
  if (s.kind === "schedule") {
    const every = s.rhythm === "weekly" ? t.weekly(t.days[`d${s.weekday}` as keyof typeof t.days]) : t[s.rhythm];
    return { text: t.ask(s.title, every), yes: t.make };
  }
  return { text: t.unused(dockTitles()[s.widget as DockCardId]), yes: t.hide };
}

/** The schedule form filled from a habit. Who does it stays open, so nothing starts before he has chosen and confirmed. */
export const formOfHabit = (s: ScheduleSuggestion): Partial<JobForm> =>
  ({ type: "schedule", brief: s.brief, project: s.project, preset: s.rhythm, at: s.at, ...(s.rhythm === "weekly" ? { days: [s.weekday] } : {}) });

/** Drawn only with something to offer. `data-drive`: a manager that drives the page may not answer for him. */
export function SuggestionView({ s, busy, problem, onYes, onNo }: { s: Suggestion; busy: boolean; problem: string | null; onYes: () => void; onNo: () => void }) {
  const { text, yes } = suggestionWords(s);
  return (
    <section aria-label={SAY().region}data-drive="owner" className="flex min-w-0 flex-col gap-1.5 px-1">
      <p className="text-xs break-words text-muted-foreground"><Mark icon={Sparkles} />{text}</p>
      <div className={cn("flex flex-wrap gap-1.5", TAP_ROW)}>
        <Button type="button" size="xs" variant="outline" className={TAP} disabled={busy} onClick={onYes}>{yes}</Button>
        <Button type="button" size="xs" variant="ghost" className={TAP} disabled={busy} onClick={onNo}>{SAY().no}</Button>
      </div>
      {problem && <p role="alert" className="text-xs break-words text-tone-danger-fg"><Mark icon={TriangleAlert} />{problem}</p>}
    </section>
  );
}

const tell = (id: string, act: SuggestionAct) => call<{ ok: boolean }>("POST", `${HABITS_PATH}/act`, { id, act });

/** `unused`: the widget this browser counted as never opened. `onWidget`: hides it, or puts it back as it was. */
export function SuggestionLine({ unused, onWidget }: { unused: DockCardId | null; onWidget: (id: DockCardId, on: boolean) => void }) {
  const canWrite = useWriteStatus().status === "write"; // a page that cannot say "No thanks" is offered nothing
  const read = useDockRead(() => getJson<{ suggestion?: Suggestion | null }>(HABITS_PATH, unused ? { unused } : {}).then((r) => r.suggestion ?? null), { on: canWrite, ms: HABITS_POLL_MS, stamp: unused ?? "", name: "card:suggestion" });
  const [form, setForm] = useState<ScheduleSuggestion | null>(null);
  const [made, setMade] = useState<JobDone | null>(null);
  const [said, setSaid] = useState<{ text: string; undo: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const s = canWrite && !read.fail ? read.data : null;
  const { reload } = read;
  const told = useRef("");
  const id = s?.id;
  // Drawn: from now on it is the week's one suggestion, and it never comes a second time.
  useEffect(() => {
    if (!id || read.restored || told.current === id || document.visibilityState !== "visible") return;
    told.current = id;
    tell(id, "shown").then((r) => { if (!r.ok) void reload(); }, () => { told.current = ""; }); // not told: the next read tries again
  }, [id, read.okAt, read.restored, reload]);
  const closeSaid = useCallback(() => setSaid(null), []);

  const act = async (what: SuggestionAct, to: Suggestion, then: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await tell(to.id, what);
      then();
      await reload();
    } catch (e) {
      setProblem(COULDNT()(SAY().save, failOf(e).message));
    } finally { setBusy(false); }
  };
  const no = (x: Suggestion) => void act("close", x, () => setSaid({ text: SAY().never,undo: () => { setSaid(null); void act("undo", x, () => {}); } }));
  const yes = (x: Suggestion) => {
    if (x.kind === "schedule") return setForm(x);
    const widget = x.widget as DockCardId;
    void act("close", x, () => {
      onWidget(widget, false);
      setSaid({ text: SAY().hidden(dockTitles()[widget]),undo: () => { setSaid(null); onWidget(widget, true); } });
    });
  };
  return (
    <>
      {s && <SuggestionView s={s} busy={busy || read.restored} problem={problem} onYes={() => yes(s)} onNo={() => no(s)} />}
      {said && <UndoToast toast={said} onUndo={said.undo} onClose={closeSaid} />}
      {form && <JobSheet open initial={formOfHabit(form)} usedProjects={[form.project]} onClose={() => setForm(null)}
        onDone={(d) => { setForm(null); setMade(d); void act("close", form, () => {}); }} />}
      <JobToast done={made} onClose={() => setMade(null)} />
    </>
  );
}
