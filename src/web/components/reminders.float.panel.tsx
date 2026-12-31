import { useState } from "react";
import { BellRing } from "lucide-react";
import { ReminderAddForm, RemindersFloatList } from "@/components/reminders.float.list.tsx";
import { EarlierToday } from "@/components/reminders.recent.tsx";
import { useRepeatJob, type Repeat } from "@/components/repeat.chip.tsx";
import { Toast } from "@/components/toaster.tsx";
import { FloatPanel } from "@/components/workspace.float.shell.tsx";
import { useApi } from "@/lib/api.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useNow } from "@/lib/now.ts";
import { quickBody } from "@/lib/reminder.form.model.ts";
import { useReminderActions } from "@/lib/reminders.actions.ts";
import { REMINDERS_PATH, writeReminder, type ReminderList } from "@/lib/reminders.client.ts";
import { REMINDERS_FLOAT_SAY as SAY } from "@/lib/reminders.float.words.ts";
import { useTelegram } from "@/lib/telegram.client.ts";
import { remindersInOrder } from "@/lib/workspace.floats.ts";

// The floating Reminders window, downloaded when first opened (reminders.float.tsx).

/** A half-typed reminder outlives its window on this page: closing it, or opening another one, loses nothing. */
const typed = { current: { text: "", when: "" } };

export function RemindersPanel({ id, tick, changed, close }: { id: string; tick: number; changed: () => void; close: () => void }) {
  const now = useNow();
  const list = useApi<ReminderList>(REMINDERS_PATH, { status: "open" }, tick);
  const acts = useReminderActions(changed);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [seed, setSeed] = useState({ key: 0, text: "", when: "" });
  const tg = useTelegram(tick).data;
  const linked = tg?.status ? !!tg.status.owner : undefined;
  const { due, upcoming } = remindersInOrder(list.data?.items ?? [], now);
  const rep = useRepeatJob();
  const [note, setNote] = useState<string | null>(null);
  const add = async (text: string, at: string, telegram: boolean, repeat: Repeat): Promise<boolean> => {
    setAdding(true); setAddError(null); setNote(null);
    try {
      if (repeat === "once") await writeReminder("POST", REMINDERS_PATH, quickBody(text, at, undefined, telegram));
      else setNote((await rep.create(repeat, text, at)).note);
      changed();
      return true;
    } catch (e) {
      setAddError(SAY().couldnt(repeat === "once" ? SAY().addIt : SAY().setUp, e instanceof Error ? e.message : String(e)));
      return false;
    } finally { setAdding(false); }
  };
  const t = SAY();
  return (
    <FloatPanel id={id} icon={BellRing} label={t.title}fullHref={hashHref("/reminders")} close={close}>
      <ReminderAddForm key={seed.key} initial={seed.key ? seed : undefined} onAdd={add} busy={adding} linked={linked} repeatable={!!rep.project} kept={typed} />
      {addError && <p role="alert" className="text-sm break-words text-tone-danger-fg">{addError}</p>}
      {acts.problem && <p role="alert" className="text-sm break-words text-tone-danger-fg">{acts.problem}</p>}
      {list.error && !list.data
        ? <p role="alert" className="text-sm break-words text-tone-danger-fg">{t.couldnt(t.load, list.error.message)}</p>
        : list.loading && !list.data
          ? <p className="px-1 text-sm text-muted-foreground">{t.loading}</p>
          : <RemindersFloatList due={due} upcoming={upcoming} now={now} busy={acts.busy} onDone={(r) => void acts.complete([r])} onSnooze={(r, at, label) => void acts.snooze([r], at, label)}
              onExample={(text, when) => setSeed((s) => ({ key: s.key + 1, text, when }))} />}
      <EarlierToday tick={tick} />
      {list.data?.next !== undefined && <a href={hashHref("/reminders")} className="px-1 text-sm text-muted-foreground underline">{t.all}</a>}
      {note && <Toast tone="success" onClose={() => setNote(null)}>{note}</Toast>}
      {acts.toast && <Toast tone="success" onClose={acts.closeToast} action={acts.toast.undo ? { label: t.undo, onClick: acts.toast.undo } : undefined}>{acts.toast.text}</Toast>}
    </FloatPanel>
  );
}
