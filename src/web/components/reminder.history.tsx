import { type ReactNode, useState } from "react";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { ReminderModal } from "@/components/reminder.modal.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getJson, useApi } from "@/lib/api.client.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { fmtTime } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { words } from "../../lang/lang.ts";
import { describeChange, REMINDER_HISTORY_PATH, whoLabel, type HistoryLine, type ReminderHistory } from "@/lib/reminders.client.ts";

const SAY = words(
  { none: "No reminder changes yet.", by: "by", older: "load older changes", load: "load the history", loading: "Loading…", more: "Load more", history: "History", close: "Close", open: "Open reminders", couldnt: (what: string, why: string) => couldnt(what, why) },
  { none: "Belum ada perubahan pengingat.", by: "oleh", older: "memuat perubahan lama", load: "memuat riwayat", loading: "Memuat…", more: "Muat lagi", history: "Riwayat", close: "Tutup", open: "Buka Reminders", couldnt: (what, why) => COULDNT("id")(what, why) },
);

/** One reminder change: what happened, to which reminder, when and by whom. */
export function ReminderChangeItem({ h, footer }: { h: HistoryLine; footer?: ReactNode }) {
  const { title, changes } = describeChange(h);
  const manager = useManagerLabel();
  return (
    <li className="flex flex-col gap-0.5 py-2.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{title}</span>
        <span title={h.id} className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{h.after?.text}</span>
      </div>
      <div className="text-xs text-muted-foreground"><time dateTime={h.at}>{fmtTime(h.at)}</time> {SAY().by} {whoLabel(h.by, manager)}</div>
      {changes.map((c) => <div key={c} className="break-words text-xs">{c}</div>)}
      {footer}
    </li>
  );
}

/** One change as opened under an Activity row, with the way to the reminder itself. */
export function ReminderDetails({ h }: { h: HistoryLine }) {
  return (
    <ul>
      <ReminderChangeItem h={h} footer={
        <span><a href={hashHref("/reminders", { q: h.id })} className="focus-ring-inset inline-flex items-center rounded-sm text-sm underline underline-offset-4 max-sm:min-h-11">{SAY().open}</a></span>
      } />
    </ul>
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
      setError(SAY().couldnt(SAY().older, (e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const t = SAY();
  if (first.error && !first.data) return <p role="alert" className="text-sm text-muted-foreground">{t.couldnt(t.load, first.error.message)}</p>;
  if (!first.data) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (!items.length) return <p className="text-sm text-muted-foreground">{t.none}</p>;
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col divide-y">
        {items.map((h, i) => <ReminderChangeItem key={`${h.at}-${h.id}-${i}`} h={h} />)}
      </ol>
      {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
      {next !== undefined && <div><Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void loadMore()}>{busy ? t.loading : t.more}</Button></div>}
    </div>
  );
}

/** The history of one reminder in a dialog; `id` null = closed. */
export function ReminderHistoryDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  return (
    <ReminderModal open={id !== null} title={SAY().history} onClose={onClose} wide>
      <div className="mt-2">{id && <ReminderHistoryList id={id} />}</div>
      <div className="mt-4 flex justify-end"><Button type="button" variant="outline" onClick={onClose}>{SAY().close}</Button></div>
    </ReminderModal>
  );
}
