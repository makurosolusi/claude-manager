import { useCallback, useEffect, useState } from "react";
import { DatabaseZap, HardDrive } from "lucide-react";
import type { StorageSummary } from "../../attachments/storage.types.ts";
import type { AppsView, MachineHistory, ProcRow, SystemView, TrashView, UsageView } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { MachineAdvice } from "@/components/machine.advice.tsx";
import { CleanupDialog } from "@/components/machine.cleanup.dialog.tsx";
import { DiskSection } from "@/components/machine.disk.tsx";
import { MachineHead } from "@/components/machine.head.tsx";
import { MemorySection } from "@/components/machine.memory.tsx";
import { PicturesSection } from "@/components/machine.pictures.tsx";
import { PrincipalThread } from "@/components/nodes.thread.principal.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { StorageCleanDialog } from "@/components/storage.clean.dialog.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { dismiss, readDismissed } from "@/lib/advice.dismiss.ts";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { useHashRoute } from "@/lib/hash.route.ts";
import { useAppClose } from "@/lib/machine.app.close.ts";
import { APPS_POLL_MS, useApps } from "@/lib/machine.apps.ts";
import { type Done, useCleanupFlow } from "@/lib/machine.flow.ts";
import { HEAD_SAY } from "@/lib/machine.head.words.ts";
import { adviceOf, type Advice, type MachineFacts } from "@/lib/machine.judge.ts";
import { SMART_SAY } from "@/lib/machine.smart.words.ts";
import { previewStop, stopOne, stopProcessText } from "@/lib/machine.stop.ts";
import { tidyUp, undoTidy, type TidyResult } from "@/lib/machine.tidy.ts";
import { SCAN_POLL_MS, SYSTEM_POLL_MS, emptyTrash, fmtBytes, killProcs, machineError, restoreBatch, startScan, trashScope, usePoll, type ProcsView } from "@/lib/machine.ts";
import { killSummary, restoreSummary, staleLine, stopAllText, stopText } from "@/lib/machine.text.ts";
import { MACHINE_SAY } from "@/lib/machine.words.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { runClean, STORAGE_API } from "@/lib/storage.client.ts";
import { deletedTotals } from "@/lib/storage.totals.ts";

type Notice = { tone: "success" | "danger"; text: string } | null;
type Ask = { id: string; title: string; body: string; label: string; run: () => Promise<Done> } | null;
type Tidied = TidyResult & { left: string[] };
type Section = "memory" | "disk" | "pictures";

const DISMISS_KEY = "cm-machine-dismissed";
/** The history grows one bucket per 5 minutes. */
const HISTORY_POLL_MS = 60_000;
/** The cleanup trash keeps a batch this long; used until the trash itself is read. */
const TRASH_DAYS = 7;
const SECTIONS: readonly string[] = ["memory", "disk", "pictures"] satisfies Section[];

const jump = (section: Section | "advice") => document.getElementById(`machine-${section}`)?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

/** A source that could not be read and has nothing to show instead. */
const failedOf = (state: { data?: unknown; error?: Error | null }, retry: () => void) =>
  state.error && state.data === undefined ? { error: state.error.message, retry } : undefined;

/** `#/machine`: the verdict, what is worth doing, then memory, disk and pictures. Reads poll; every write goes through `act`. */
export function MachinePage() {
  const t = MACHINE_SAY();
  const h = HEAD_SAY();
  const open = useHashRoute().params.get("open");
  const readOnly = useWriteStatus().status !== "write";
  const now = useNow(SECOND_TICK_MS);
  const [sysTick, bumpSys] = usePoll(SYSTEM_POLL_MS);
  const [scanOn, setScanOn] = useState(false);
  const [usageTick, bumpUsage] = usePoll(SCAN_POLL_MS, scanOn);
  const [trashTick, bumpTrash] = usePoll(SYSTEM_POLL_MS * 6);
  const [appsTick, bumpApps] = usePoll(APPS_POLL_MS);
  const [historyTick, bumpHistory] = usePoll(HISTORY_POLL_MS);
  const sys = useApi<SystemView>("/api/machine/system", {}, sysTick);
  const procs = useApi<ProcsView>("/api/machine/processes", {}, sysTick);
  const apps: { data?: AppsView; error?: Error | null; okAt?: number } = useApps(appsTick);
  const usage = useApi<UsageView>("/api/machine/usage", {}, usageTick);
  const trash = useApi<TrashView>("/api/machine/trash", {}, trashTick);
  const history = useApi<MachineHistory>("/api/machine/history", {}, historyTick);
  // Not polled: a refetch would reset the paged lists under the owner; it moves after a write and on Retry.
  const [storageTick, setStorageTick] = useState(0);
  const bumpStorage = () => setStorageTick((n) => n + 1);
  const storage = useApi<StorageSummary>(STORAGE_API, {}, storageTick);
  const [cleanImages, setCleanImages] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [tidied, setTidied] = useState<Tidied | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [memoryOpen, setMemoryOpen] = useState<"processes">();
  const [, setDismissals] = useState(0);
  const closeNotice = useCallback(() => setNotice(null), []);
  const closeTidied = useCallback(() => setTidied(null), []);
  const close = useAppClose(bumpApps);
  useEffect(() => setScanOn(usage.data?.status === "scanning"), [usage.data?.status]);

  const busy = pending !== null || close.busy;
  // After any write every block refetches: the process list after a kill, disk numbers and the trash after a cleanup.
  const act = async (fn: () => Promise<Done | null>, id = "") => {
    setPending(id);
    try {
      const d = await fn();
      if (d !== null) setNotice(typeof d === "string" ? { tone: "success", text: d } : d);
    } catch (e) {
      setNotice({ tone: "danger", text: machineError(e) });
    } finally {
      setPending(null);
      bumpTrash(); bumpUsage(); bumpSys(); bumpStorage(); bumpHistory();
    }
  };
  const clean = useCleanupFlow(act, (text) => setNotice({ tone: "danger", text }));

  const stop = (rows: ProcRow[], title: string, body: string, id = "") =>
    setAsk({ id, title, body, label: t.stop, run: async () => { const s = killSummary(await killProcs(rows)); return { tone: s.ok ? "success" : "danger", text: s.text }; } });
  // Stop process: read the command line first so the dialog names pid, command and start time; the server rechecks both on Stop.
  const stopProcess = async (r: ProcRow) => {
    try {
      const look = await previewStop(r.pid);
      setAsk({ id: "", title: t.stopPid(look.pid), body: stopProcessText(look), label: t.stopProcess, run: async () => { const s = killSummary([await stopOne(look)]); return { tone: s.ok ? "success" : "danger", text: s.text }; } });
    } catch (e) { setNotice({ tone: "danger", text: machineError(e) }); }
  };
  const emptyPictures = (bytes: number, id = "") => setAsk({ id, title: h.picturesAsk, body: h.picturesBody(fmtBytes(bytes)), label: SMART_SAY().deleteForGood, run: () => cleanPictures(0, "trash") });
  const cleanPictures = async (days: number, scope: "all" | "trash"): Promise<Done> => {
    const r = await runClean(days, scope);
    return `${h.picturesGone(r.removed.files, fmtBytes(r.removed.bytes))}${r.keptReferenced > 0 ? ` ${h.picturesKept(r.keptReferenced)}` : ""}`;
  };
  // `keepProfiles` is the advice's press: it leaves the browser profiles (saved logins) where they are.
  const emptyBatch = (batch: string, id = "", keepProfiles = false) => {
    const scope = trashScope(trash.data, batch, keepProfiles);
    const kept = scope.kept ? ` ${t.trashKept}` : "";
    setAsk({ id, title: batch === "all" ? t.emptyTrashQuestion : t.deleteBatchQuestion, body: `${t.trashConfirm(fmtBytes(scope.bytes), scope.profiles)}${kept}`, label: batch === "all" ? h.emptyTrashAsk : t.deleteBatch, run: async () => { await emptyTrash(batch, keepProfiles); return `${t.trashEmptied}${kept}`; } });
  };
  const tidy = (a: Advice) => void act(async () => {
    const result = await tidyUp(a.items ?? []);
    const names: Partial<Record<string, { name: string }>> = SMART_SAY().part;
    const left = result.skipped.map((item) => names[usage.data?.rows.find((r) => r.cleanup === item)?.id ?? item]?.name ?? item);
    setTidied({ ...result, left });
    return null;
  }, a.id);

  const run = (a: Advice) => {
    if (a.procs) stop(a.procs, t.stopAllQuestion, stopAllText(a.procs), a.id);
    else if (a.app) (close.ignored.has(a.app.asn) ? close.askForce : close.askClose)(a.app);
    else if (a.id === "tidy") tidy(a);
    else if (a.id === "deleted-pictures") emptyPictures(a.gainBytes, a.id);
    else if (a.id === "empty-trash") emptyBatch("all", a.id, true);
  };
  const confirmAsk = () => { const a = ask; setAsk(null); if (a) void act(a.run, a.id); };

  const facts: MachineFacts = {
    sys: sys.data ?? null, procs: procs.data ? procs.data.procs ?? [] : null, apps: apps.data ?? null,
    usage: usage.data ?? null, trash: trash.data ?? null, pictures: storage.data ?? null,
    stale: staleLine([sys, procs, apps], now),
  };
  const advice = adviceOf(facts, readDismissed(DISMISS_KEY, now));
  const settled = [procs, apps, usage, storage].every((s) => s.data !== undefined || Boolean(s.error));
  const ready = settled && sys.data !== undefined;
  // Once everything above the target has its height; a later refetch never moves the page again.
  useEffect(() => { if (ready && open && SECTIONS.includes(open)) jump(open as Section); }, [open, ready]);

  const sysFailed = failedOf(sys, bumpSys);
  const storageFailed = failedOf(storage, bumpStorage);

  return (
    <div className="@container flex flex-col gap-4">
      <PageHeader title="Machine" icon={HardDrive} description={t.subtitle} />
      {readOnly && <p className="text-xs text-muted-foreground">{t.readOnly}</p>}
      {notice && <Toast tone={notice.tone} onClose={closeNotice}>{notice.text}</Toast>}
      {close.notice && <Toast tone={close.notice.tone} onClose={close.dismissNotice}>{close.notice.text}</Toast>}
      {tidied && (
        <Toast tone={tidied.moved ? "success" : tidied.left.length ? "danger" : "info"} onClose={closeTidied}
          action={tidied.batches.length ? { label: h.undo, onClick: () => void act(async () => { const r = await undoTidy(tidied.batches); return { tone: r.kept ? "danger" : "success", text: restoreSummary(r) }; }) } : undefined}>
          {[tidied.moved ? `${h.moved(fmtBytes(tidied.bytes))} ${h.freeLater(trash.data?.retentionDays ?? TRASH_DAYS)}` : h.nothingTidied, tidied.left.length ? h.leftOut(tidied.left.join(", ")) : ""].join(" ").trim()}
        </Toast>
      )}
      <MachineHead facts={facts} advice={advice} history={history.data ?? null} now={now} settled={settled}
        failed={sysFailed && { error: h.failed(t.what.system, sysFailed.error), retry: sysFailed.retry }} onJump={jump} />
      <MachineAdvice advice={advice} loading={!settled} readOnly={readOnly} busy={busy} pending={pending} ignored={close.ignored} forceQuit={t.forceQuit} rows={usage.data?.rows ?? []}
        onRun={run} onShow={(a) => a.app && close.show(a.app)} onSeeLeftovers={() => { setMemoryOpen("processes"); jump("memory"); }}
        onDismiss={(id) => { dismiss(DISMISS_KEY, id, Date.now()); setDismissals((n) => n + 1); }} />
      <div className="grid grid-cols-1 items-start gap-4 @5xl:grid-cols-2">
        <MemorySection facts={facts} readOnly={readOnly} busy={busy} open={memoryOpen} close={close}
          failed={{ sys: sysFailed, procs: failedOf(procs, bumpSys), apps: failedOf(apps, bumpApps) }}
          procsHidden={procs.data?.privacy === true} procsSupported={procs.data?.supported}
          onStop={(r) => stop([r], t.stopQuestion(r.label), stopText(r))} onStopAll={(rows) => stop(rows, t.stopAllQuestion, stopAllText(rows))} onStopProcess={(r) => void stopProcess(r)} />
        <DiskSection facts={facts} readOnly={readOnly} busy={busy} now={now} scanning={scanOn} failed={{ usage: failedOf(usage, bumpUsage), trash: failedOf(trash, bumpTrash) }}
          onScan={() => void act(async () => { await startScan(); return t.scanStarted; })} onClean={clean.open}
          onRestore={(id) => void act(async () => restoreSummary(await restoreBatch(id)))} onEmpty={emptyBatch} onJumpToPictures={() => jump("pictures")} />
      </div>
      {storageFailed ? (
        <div id="machine-pictures">
          <Panel icon={DatabaseZap} title={t.what.storage}>
            <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
              {h.failed(t.what.storage, storageFailed.error)}
              <Button size="xs" variant="outline" onClick={storageFailed.retry} className={TAP}>{h.retry}</Button>
            </p>
          </Panel>
        </div>
      ) : (
        <PicturesSection summary={storage.data ?? null} readOnly={readOnly} busy={busy} now={now} tick={storageTick}
          onEmptyDeleted={() => { if (storage.data) emptyPictures(deletedTotals(storage.data).bytes); }} onCleanOlder={() => setCleanImages(true)} />
      )}
      <StorageCleanDialog open={cleanImages} busy={busy} onCancel={() => setCleanImages(false)} onConfirm={(days) => { setCleanImages(false); void act(() => cleanPictures(days, "all")); }} />
      <CleanupDialog item={clean.item} older={clean.older} preview={clean.preview} loading={clean.item !== null && clean.preview === null} busy={busy} now={now} onOlder={clean.setOlder} onConfirm={clean.confirm} onCancel={clean.close} />
      <PrincipalThread now={now} />
      <ConfirmDialog {...close.dialog} />
      <ConfirmDialog open={ask !== null} title={ask?.title ?? ""} body={ask?.body ?? ""} confirmLabel={ask?.label ?? t.ok} destructive busy={busy} onCancel={() => setAsk(null)} onConfirm={confirmAsk} />
    </div>
  );
}
