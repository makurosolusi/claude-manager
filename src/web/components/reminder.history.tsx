import { type ReactNode, useState } from "react";
import { ReminderModal } from "@/components/reminder.modal.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getJson, useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtTime } from "@/lib/format.ts";
import { describeChange, REMINDER_HISTORY_PATH, whoLabel, type HistoryLine, type ReminderHistory } from "@/lib/reminders.client.ts";

export const NO_REMINDER_HISTORY = "No reminder changes yet.";

/** One reminder change: what happened, to which reminder, when and by whom. */
export function ReminderChangeItem({ h, footer }: { h: HistoryLine; footer?: ReactNode }) {
  const { title, changes } = describeChange(h);
  return (
    <li className="flex flex-col gap-0.5 py-2.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{title}</span>
        <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{h.id}{h.after ? `: ${h.after.text}` : ""}</span>
      </div>
      <div className="text-xs text-muted-foreground"><time dateTime={h.at}>{fmtTime(h.at)}</time> by {whoLabel(h.by)}</div>
      {changes.map((c) => <div key={c} className="break-words text-xs">{c}</div>)}
      {footer}
    </li>
  );
}

/** Every change to reminders (or to one, with `id`), newest first, with "Load more" for older ones. `tick` refetches the first page. */
export function ReminderHistoryList({ id, tick = 0 }: { id?: string; tick?: number }) {
  const first = useApi<ReminderHistory>(REMINDER_HISTORY_PATH, { id }, tick);
  const [more, setMore] = useState<{ id?: string; items: ReminderHistory["items"]; next?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const extra = more?.id === id ? more : null;
  const items = [...(first.data?.items ?? []), ...(extra?.items ?? [])];
  const next = extra ? extra.next : first.data?.next;

  const loadMore = async () => {
    setBusy(true);
    setError(null);
    try {
      const page = await getJson<ReminderHistory>(REMINDER_HISTORY_PATH, { id, before: next });
      setMore({ id, items: [...(extra?.items ?? []), ...page.items], next: page.next });
    } catch (e) {
      setError(couldnt("load older changes", (e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  if (first.error && !first.data) return <p role="alert" className="text-sm text-muted-foreground">{couldnt("load the history", first.error.message)}</p>;
  if (!first.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!items.length) return <p className="text-sm text-muted-foreground">{NO_REMINDER_HISTORY}</p>;
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col divide-y">
        {items.map((h, i) => <ReminderChangeItem key={`${h.at}-${h.id}-${i}`} h={h} />)}
      </ol>
      {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
      {next !== undefined && <div><Button size="sm" variant="outline" disabled={busy} onClick={() => void loadMore()}>{busy ? "Loading…" : "Load more"}</Button></div>}
    </div>
  );
}

/** The history of one reminder in a dialog; `id` null = closed. */
export function ReminderHistoryDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  return (
    <ReminderModal open={id !== null} title={id ? `History of ${id}` : "History"} onClose={onClose} wide>
      <div className="mt-2">{id && <ReminderHistoryList id={id} />}</div>
      <div className="mt-4 flex justify-end"><Button type="button" variant="outline" onClick={onClose}>Close</Button></div>
    </ReminderModal>
  );
}
