import { useState } from "react";
import { BellRing, ListFilter, Plus } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DataTable } from "@/components/data.table.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { ReminderDialog, type ReminderDialogMode, type ReminderForm } from "@/components/reminder.dialog.tsx";
import { ReminderHistoryDialog } from "@/components/reminder.history.tsx";
import { reminderColumns } from "@/components/reminders.columns.tsx";
import type { ReminderAction } from "@/components/reminder.row.menu.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { fetchReminders, REMINDER_FILTERS, reminderFilter, REMINDERS_PATH, writeReminder, type Reminder, type ReminderList } from "@/lib/reminders.client.ts";

export const REMINDERS_ROUTE = "/reminders";
export const NO_REMINDERS = "No reminders yet. Add one and claude-manager tells you when it is due, in the dashboard and at your next session.";
const LABEL = { open: "Open", done: "Done", all: "All" } as const;
const NO_MATCH = { open: "Nothing is waiting for you.", done: "Nothing is done yet.", all: NO_REMINDERS } as const;

type Dialog = { mode: ReminderDialogMode; r?: Reminder } | null;

/** `#/reminders`: add, edit, snooze, finish and delete reminders; every change is kept in the history. */
export function RemindersPage({ dataVersion, params }: { dataVersion: number; params: URLSearchParams }) {
  const filter = reminderFilter(params.get("status"));
  const canWrite = useWriteStatus().status === "write";
  const [version, setVersion] = useState(0);
  const key = `${filter}:${version}`;
  const { data, error, loading } = useApi<ReminderList>(REMINDERS_PATH, { status: filter }, dataVersion + version);
  const [more, setMore] = useState<{ key: string; items: Reminder[]; next?: number }>({ key: "", items: [] });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Reminder | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const extra = more.key === key ? more : { key, items: [] as Reminder[], next: undefined };
  const rows = data ? [...data.items, ...extra.items] : undefined;
  const next = extra.items.length ? extra.next : data?.next;

  const refresh = () => setVersion((n) => n + 1);
  const run = async (what: string, fn: () => Promise<unknown>, reload = true) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      if (reload) refresh();
    } catch (e) {
      setProblem(couldnt(what, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  const onAct = (a: ReminderAction, r: Reminder) => {
    if (a === "history") setHistory(r.id);
    else if (a === "delete") setDeleting(r);
    else if (a === "toggle") void run(r.status === "done" ? "reopen the reminder" : "mark the reminder done", () => writeReminder("PATCH", `${REMINDERS_PATH}/${r.id}`, { status: r.status === "done" ? "open" : "done" }));
    else setDialog({ mode: a, r });
  };
  const submit = async (f: ReminderForm) => {
    const { mode, r } = dialog!;
    if (mode === "add") await writeReminder("POST", REMINDERS_PATH, f);
    else if (mode === "edit") await writeReminder("PATCH", `${REMINDERS_PATH}/${r!.id}`, { text: f.text, at: f.at });
    else await writeReminder("POST", `${REMINDERS_PATH}/${r!.id}/snooze`, { at: f.at });
    refresh();
  };
  const loadMore = () => run("load more reminders", async () => {
    const page = await fetchReminders(filter, next);
    setMore({ key, items: [...extra.items, ...page.items], next: page.next });
  }, false);

  const facet = {
    id: "status", label: "Status", icon: ListFilter, selected: [filter],
    onChange: (v: string[]) => { location.hash = hashHref(REMINDERS_ROUTE, { status: v.at(-1) === "open" ? undefined : v.at(-1) }); },
    options: REMINDER_FILTERS.map((f) => ({ value: f, label: LABEL[f], count: data?.counts[f] ?? 0 })),
  };
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.reminders} title="Reminders" description="Things you asked to be reminded of, in the dashboard and at your next session."
        actions={canWrite && <Button onClick={() => setDialog({ mode: "add" })}><Plus aria-hidden />Add reminder</Button>} />
      <Panel title="Reminders">
        <TableToolbar facets={[facet]} onReset={() => { location.hash = hashHref(REMINDERS_ROUTE); }}
          summary={<span className="tabular-nums">{rows ? `${plural(rows.length, "reminder")}${next !== undefined ? ", more available" : ""}` : "Loading…"}</span>} />
        <DataTable label="Reminders" rows={rows} columns={reminderColumns(canWrite, onAct)} rowKey={(r) => r.id} loading={loading && !data}
          error={error && !data ? new Error(couldnt("load reminders", error.message)) : undefined} onRetry={refresh}
          empty={<span className="inline-flex flex-col items-center gap-2"><BellRing aria-hidden className="size-5" />{NO_MATCH[filter]}</span>} />
        {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
        {data && next !== undefined && <div><Button size="sm" variant="outline" disabled={busy} onClick={() => void loadMore()}>{busy ? "Loading…" : "Load more"}</Button></div>}
      </Panel>
      <ReminderDialog mode={dialog?.mode ?? "add"} reminder={dialog?.r} open={dialog !== null} onSubmit={submit} onClose={() => setDialog(null)} />
      <ReminderHistoryDialog id={history} onClose={() => setHistory(null)} />
      <ConfirmDialog open={deleting !== null} title="Delete this reminder?" destructive busy={busy} confirmLabel="Delete" body={<>"{deleting?.text}" leaves the list. Its history stays.</>}
        onConfirm={() => void run("delete the reminder", () => writeReminder("DELETE", `${REMINDERS_PATH}/${deleting!.id}`)).then(() => setDeleting(null))} onCancel={() => setDeleting(null)} />
    </div>
  );
}
