import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { BulkBar, DueBanner } from "@/components/reminder.bars.tsx";
import { AllDone, ReminderToastBar, RemindersEmpty } from "@/components/reminder.empty.tsx";
import { ReminderFilters } from "@/components/reminder.filters.tsx";
import { ReminderHistoryDialog } from "@/components/reminder.history.tsx";
import type { RowAction } from "@/components/reminder.item.tsx";
import { ReminderList } from "@/components/reminder.list.tsx";
import { QuickAdd } from "@/components/reminder.quick.add.tsx";
import { ReminderSheet } from "@/components/reminder.sheet.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { fmtInt, fmtProject, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { useNow } from "@/lib/now.ts";
import type { ReminderDraft } from "@/lib/reminder.form.model.ts";
import { useReminderActions } from "@/lib/reminders.actions.ts";
import { fetchReminders, isDueNow, REMINDERS_PATH, type Reminder, type ReminderList as Page } from "@/lib/reminders.client.ts";
import { groupReminders, isFiltered, matches, paramsOf, projectsOf, queryOf, rangeIds, type ReminderQuery } from "@/lib/reminders.view.ts";
import type { ManagersList } from "../../server/managers.types.ts";

const SAY = words(
  {
    title: "Reminders", what: "Things to come back to, for you and your managers. Due ones show here and at your next session.", add: "Add reminder", retry: "Retry", loading: "Loading reminders…",
    couldntLoad: (why: string) => couldnt("load reminders", why), copy: (id: string) => `copy reminder ${id}`, noClipboard: "this browser blocks the clipboard here", copied: "Copied to the clipboard",
    loadMoreWhat: "load more reminders", showing: (n: number, of: number) => `Showing ${n} of ${of} reminders`, showMore: "Show more", loadMore: "Load more",
    move: "move", select: "select", range: "Shift-click range", edit: "edit", complete: "complete", fresh: "new reminder",
    del: "Delete", delTitle: (n: number) => (n === 1 ? "Delete this reminder?" : `Delete ${plural(n, "reminder")}?`),
    delOne: (text: string) => `"${text}" leaves the list. Its history stays.`, delMany: "They leave the list. Their history stays.",
  },
  {
    title: "Pengingat", what: "Hal yang perlu ditindaklanjuti, untuk Anda dan manager Anda. Yang sudah jatuh tempo tampil di sini dan di sesi Anda berikutnya.", add: "Tambah pengingat", retry: "Coba lagi", loading: "Memuat pengingat…",
    couldntLoad: (why) => COULDNT("id")("memuat pengingat", why), copy: (id) => `menyalin pengingat ${id}`, noClipboard: "browser ini memblokir papan klip di sini", copied: "Disalin ke papan klip",
    loadMoreWhat: "memuat pengingat lainnya", showing: (n, of) => `Menampilkan ${fmtInt(n)} dari ${fmtInt(of)} pengingat`, showMore: "Tampilkan lagi", loadMore: "Muat lagi",
    move: "pindah", select: "pilih", range: "Shift-klik untuk rentang", edit: "ubah", complete: "selesaikan", fresh: "pengingat baru",
    del: "Hapus", delTitle: (n) => (n === 1 ? "Hapus pengingat ini?" : `Hapus ${fmtInt(n)} pengingat?`),
    delOne: (text) => `"${text}" dihapus dari daftar. Riwayatnya tetap ada.`, delMany: "Semuanya dihapus dari daftar. Riwayatnya tetap ada.",
  },
);

export const REMINDERS_ROUTE = "/reminders";
/** Open reminders the page loads at once; the API's own page cap. */
const OPEN_LIMIT = 200;
const DONE_LIMIT = 50;
/** Reminder rows drawn before Show more, and added per click. */
const ROWS_PAGE = 20;

/** The first `cap` reminders across the groups, in order; a group left empty is dropped. */
function takeRows<G extends { items: Reminder[] }>(groups: G[], cap: number): G[] {
  let left = cap;
  return groups.flatMap((g) => {
    const items = g.items.slice(0, left);
    left -= items.length;
    return items.length ? [{ ...g, items }] : [];
  });
}

type SheetState = { editing?: Reminder; initial?: Partial<ReminderDraft> } | null;

/** `#/reminders`: open reminders grouped by time, quick add, snooze, bulk changes and the done ones; filters live in the URL. */
export function RemindersPage({ dataVersion, params }: { dataVersion: number; params: URLSearchParams }) {
  const query = queryOf(params);
  const canWrite = useWriteStatus().status === "write";
  const now = useNow();
  const [version, setVersion] = useState(0);
  const tick = dataVersion + version;
  const open = useApi<Page>(REMINDERS_PATH, { status: "open", limit: OPEN_LIMIT }, tick);
  const done = useApi<Page>(REMINDERS_PATH, { status: "done", limit: DONE_LIMIT }, tick);
  const [more, setMore] = useState<{ tick: number; items: Reminder[]; next?: number }>({ tick: -1, items: [] });
  const managers = useApi<ManagersList>(open.data?.items.some((r) => r.author.startsWith("manager:")) ? "/api/managers" : null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Reminder[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [seed, setSeed] = useState<{ text: string; n: number }>({ text: "", n: 0 });
  const refresh = () => setVersion((n) => n + 1);
  const act = useReminderActions(refresh);

  const extra = more.tick === tick ? more : { tick, items: [] as Reminder[], next: undefined };
  const openRows = useMemo(() => (open.data ? [...open.data.items, ...extra.items] : undefined), [open.data, extra.items]);
  const next = extra.items.length ? extra.next : open.data?.next;
  const doneRows = done.data?.items ?? [];
  const source = query.status === "done" ? doneRows : [...(openRows ?? []), ...doneRows];
  const shown = source.filter((r) => matches(r, query));
  const [rowCap, setRowCap] = useState(ROWS_PAGE);
  const groups = takeRows(groupReminders(shown, now), rowCap);
  const liveGroups = groups.filter((g) => g.key !== "done");
  const dueNow = (openRows ?? []).filter((r) => isDueNow(r, now));
  const names = useMemo(() => new Map((managers.data?.managers ?? []).map((m) => [m.id, m.name ?? fmtProject(m.cwd)])), [managers.data]);
  const byId = (ids: Iterable<string>) => [...ids].flatMap((id) => source.find((r) => r.id === id) ?? []);
  const chosen = byId(selected);
  const order = groups.flatMap((g) => g.items.map((r) => r.id));
  const nothingAtAll = open.data && done.data && open.data.counts.all === 0;

  const setQuery = (q: ReminderQuery) => location.replace(hashHref(REMINDERS_ROUTE, paramsOf(q)));
  const clearSelection = () => { setSelected(new Set()); setAnchor(null); };
  const select = (id: string, how: "toggle" | "range" | "only") => {
    setSelected((s) => {
      if (how === "only") return new Set([id]);
      if (how === "range") return new Set([...s, ...rangeIds(order, anchor, id)]);
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
    if (how !== "range") setAnchor(id);
  };
  const onAct = (a: RowAction, r: Reminder) => {
    if (a === "edit") setSheet({ editing: r });
    else if (a === "history") setHistory(r.id);
    else if (a === "delete") setDeleting([r]);
    else if (a === "select") select(r.id, "toggle");
    else if (!navigator.clipboard) act.report(SAY().copy(r.id), new Error(SAY().noClipboard));
    else navigator.clipboard.writeText(r.text).then(() => act.notify(SAY().copied), (e: unknown) => act.report(SAY().copy(r.id), e));
  };
  const toggleDone = (r: Reminder) => void (r.status === "done" ? act.reopen([r]) : act.complete([r]));
  /** Runs a bulk change; only the reminders it could not change stay selected. */
  const bulk = async (fn: (rs: Reminder[]) => Promise<Reminder[]>) => { setSelected(new Set((await fn(chosen)).map((r) => r.id))); setAnchor(null); };
  const loadMore = async () => {
    try {
      const page = await fetchReminders("open", next);
      setMore({ tick, items: [...extra.items, ...page.items], next: page.next });
    } catch (e) {
      act.report(SAY().loadMoreWhat, e);
    }
  };
  const failed = (open.error && !open.data) || (done.error && !done.data);
  const quickProject = query.scope !== "all" && query.scope !== "global" ? query.scope : undefined;

  const t = SAY();
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 pb-24">
      <PageHeader icon={NAV_ICON.reminders} title={t.title} description={t.what}
        actions={canWrite && <Button className="max-sm:min-h-11" onClick={() => setSheet({})}><Plus aria-hidden />{t.add}</Button>} />
      <DueBanner count={dueNow.length} canWrite={canWrite} busy={act.busy} onDone={() => void act.complete(dueNow)} onSnooze={(at, label) => void act.snooze(dueNow, at, label)} />
      {canWrite && <QuickAdd key={seed.n} initial={seed.text} project={quickProject} onAdded={refresh} onMore={(text) => setSheet({ initial: { text } })} />}
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm">
          <span className="flex-1">{t.couldntLoad((open.error ?? done.error)!.message)}</span>
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={refresh}>{t.retry}</Button>
        </div>
      ) : !openRows || !done.data ? (
        <p className="px-2 text-sm text-muted-foreground" role="status">{t.loading}</p>
      ) : nothingAtAll ? (
        <RemindersEmpty canWrite={canWrite} onExample={(text) => setSeed((s) => ({ text, n: s.n + 1 }))} onAdd={() => setSheet({})} />
      ) : (
        <>
          <ReminderFilters query={query} projects={projectsOf(source)} counts={{ open: open.data?.counts.open, done: open.data?.counts.done }} onChange={setQuery} />
          {query.status === "open" && !liveGroups.length && <AllDone filtered={isFiltered(query)} />}
          {query.status === "done" && !groups.length && <AllDone filtered={isFiltered(query)} />}
          <ReminderList groups={groups} now={now} names={names} canWrite={canWrite} selected={selected} doneOpen={query.status === "done"}
            onSelect={select} onClearSelection={clearSelection} onComplete={toggleDone} onSnooze={(r, at, label) => void act.snooze([r], at, label)} onAct={onAct} />
          {shown.length > rowCap && (
            <div className="flex flex-wrap items-center gap-3">
              <p role="status" className="text-xs text-muted-foreground">{t.showing(rowCap, shown.length)}</p>
              <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => setRowCap((n) => n + ROWS_PAGE)}>{t.showMore}</Button>
            </div>
          )}
          {query.status === "open" && next !== undefined && <div><Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => void loadMore()}>{t.loadMore}</Button></div>}
          <p className="px-2 text-xs text-muted-foreground max-sm:hidden">
            <kbd className="font-sans">j</kbd>/<kbd className="font-sans">k</kbd> {t.move} · <kbd className="font-sans">x</kbd> {t.select} · {t.range} · <kbd className="font-sans">e</kbd> {t.edit} · <kbd className="font-sans">Enter</kbd> {t.complete} · <kbd className="font-sans">/</kbd> {t.fresh}
          </p>
        </>
      )}
      {act.problem && <p role="alert" className="text-sm text-tone-danger-fg">{act.problem}</p>}
      <BulkBar count={chosen.length} canWrite={canWrite} busy={act.busy} onClear={clearSelection}
        onComplete={() => void bulk((rs) => act.complete(rs.filter((r) => r.status !== "done")))}
        onSnooze={(at, label) => void bulk((rs) => act.snooze(rs.filter((r) => r.status !== "done"), at, label))}
        onDelete={() => setDeleting(chosen)} />
      <ReminderToastBar toast={act.toast} onClose={act.closeToast} />
      <ReminderSheet open={sheet !== null} editing={sheet?.editing} initial={sheet?.initial} onClose={() => setSheet(null)} onDone={() => { setSheet(null); refresh(); }} />
      <ReminderHistoryDialog id={history} onClose={() => setHistory(null)} />
      <ConfirmDialog open={deleting !== null} destructive busy={act.busy} confirmLabel={t.del}
        title={t.delTitle(deleting?.length ?? 0)}
        body={deleting?.length === 1 ? t.delOne(deleting[0]!.text) : t.delMany}
        onConfirm={() => void act.remove(deleting ?? []).then((failed) => { setDeleting(null); setSelected(new Set(failed.map((r) => r.id))); })} onCancel={() => setDeleting(null)} />
    </div>
  );
}
