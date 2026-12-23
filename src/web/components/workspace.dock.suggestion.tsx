import { useCallback, useEffect, useRef, useState } from "react";
import type { ScheduleSuggestion, Suggestion, SuggestionAct } from "../../habits/habits.types.ts";
import { JobSheet, type JobDone } from "@/components/job.form.tsx";
import { JobToast } from "@/components/job.toast.tsx";
import { Button } from "@/components/ui/button.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { getJson } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import type { JobForm } from "@/lib/job.form.model.ts";
import { call } from "@/lib/managers.client.ts";
import { failOf, useDockRead } from "@/lib/workspace.dock.read.ts";
import { DOCK_CARD_TITLES, type DockCardId } from "@/lib/workspace.layout.ts";

// The one quiet suggestion at the top of the Overview. The host picks it (at most one new one a week, none twice); it is no "Needs you"
// item, carries no number and makes no sound.

const HABITS_PATH = "/api/habits";
const HABITS_POLL_MS = 5 * 60_000;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const EVERY = { daily: () => "every day", weekdays: () => "every weekday", weekly: (day: number) => `every ${DAYS[day]}` };
/** The line's words. A request is quoted: it is his old text. */
export function suggestionWords(s: Suggestion): { text: string; yes: string } {
  if (s.kind === "schedule") return { text: `You ask for “${s.title}” ${EVERY[s.rhythm](s.weekday)}. Make it a schedule?`, yes: "Make it a schedule" };
  return { text: `You have not opened ${DOCK_CARD_TITLES[s.widget as DockCardId]} here in 30 days of use. Hide it?`, yes: "Hide it" };
}

/** The schedule form filled from a habit. Who does it stays open, so nothing starts before he has chosen and confirmed. */
export const formOfHabit = (s: ScheduleSuggestion): Partial<JobForm> =>
  ({ type: "schedule", brief: s.brief, project: s.project, preset: s.rhythm, at: s.at, ...(s.rhythm === "weekly" ? { days: [s.weekday] } : {}) });

/** Drawn only with something to offer. `data-drive`: a manager that drives the page may not answer for him. */
export function SuggestionView({ s, busy, problem, onYes, onNo }: { s: Suggestion; busy: boolean; problem: string | null; onYes: () => void; onNo: () => void }) {
  const { text, yes } = suggestionWords(s);
  return (
    <section aria-label="Suggestion" data-drive="owner" className="flex min-w-0 flex-col gap-1.5 px-1">
      <p className="text-xs break-words text-muted-foreground">{text}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="xs" variant="outline" className="max-sm:h-11" disabled={busy} onClick={onYes}>{yes}</Button>
        <Button type="button" size="xs" variant="ghost" className="max-sm:h-11" disabled={busy} onClick={onNo}>No thanks</Button>
      </div>
      {problem && <p role="alert" className="text-xs break-words text-tone-danger-fg">{problem}</p>}
    </section>
  );
}

const tell = (id: string, act: SuggestionAct) => call<{ ok: boolean }>("POST", `${HABITS_PATH}/act`, { id, act });

/** `unused`: the widget this browser counted as never opened. `onWidget`: hides it, or puts it back as it was. */
export function SuggestionLine({ unused, onWidget }: { unused: DockCardId | null; onWidget: (id: DockCardId, on: boolean) => void }) {
  const canWrite = useWriteStatus().status === "write"; // a page that cannot say "No thanks" is offered nothing
  const read = useDockRead(() => getJson<{ suggestion?: Suggestion | null }>(HABITS_PATH, unused ? { unused } : {}).then((r) => r.suggestion ?? null), { on: canWrite, ms: HABITS_POLL_MS, key: unused ?? "" });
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
    if (!id || told.current === id || document.visibilityState !== "visible") return;
    told.current = id;
    tell(id, "shown").then((r) => { if (!r.ok) void reload(); }, () => { told.current = ""; }); // not told: the next read tries again
  }, [id, read.okAt, reload]);
  const closeSaid = useCallback(() => setSaid(null), []);

  const act = async (what: SuggestionAct, to: Suggestion, then: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await tell(to.id, what);
      then();
      await reload();
    } catch (e) {
      setProblem(couldnt("save your answer", failOf(e).message));
    } finally { setBusy(false); }
  };
  const no = (x: Suggestion) => void act("close", x, () => setSaid({ text: "This will not be suggested again.", undo: () => { setSaid(null); void act("undo", x, () => {}); } }));
  const yes = (x: Suggestion) => {
    if (x.kind === "schedule") return setForm(x);
    const widget = x.widget as DockCardId;
    void act("close", x, () => {
      onWidget(widget, false);
      setSaid({ text: `${DOCK_CARD_TITLES[widget]} is hidden. Customize widgets shows it again.`, undo: () => { setSaid(null); onWidget(widget, true); } });
    });
  };
  return (
    <>
      {s && <SuggestionView s={s} busy={busy} problem={problem} onYes={() => yes(s)} onNo={() => no(s)} />}
      {said && <UndoToast toast={said} onUndo={said.undo} onClose={closeSaid} />}
      {form && <JobSheet open initial={formOfHabit(form)} usedProjects={[form.project]} onClose={() => setForm(null)}
        onDone={(d) => { setForm(null); setMade(d); void act("close", form, () => {}); }} />}
      <JobToast done={made} onClose={() => setMade(null)} />
    </>
  );
}
