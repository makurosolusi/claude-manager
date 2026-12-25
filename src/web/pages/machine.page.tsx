import { useEffect, useState } from "react";
import { HardDrive } from "lucide-react";
import type { SystemView, TrashView, UsageView } from "../../server/machine.types.ts";
import { Async } from "@/components/claude.ui.tsx";
import { AppsPanel } from "@/components/machine.apps.tsx";
import { APPS_POLL_MS, useApps } from "@/lib/machine.apps.ts";
import { CleanupDialog } from "@/components/machine.cleanup.dialog.tsx";
import { ProcessesPanel } from "@/components/machine.processes.tsx";
import { SystemPanel } from "@/components/machine.system.tsx";
import { TrashPanel, trashConfirm } from "@/components/machine.trash.tsx";
import { UsagePanel } from "@/components/machine.usage.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { StorageCleanDialog } from "@/components/storage.clean.dialog.tsx";
import { deletedTotals, emptyDeletedLabel, emptyTrashText, StoragePanel } from "@/components/storage.panel.tsx";
import { words } from "../../lang/lang.ts";
import type { StorageSummary } from "../../attachments/storage.types.ts";
import { cleanResultText, runClean, STORAGE_API } from "@/lib/storage.client.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PrincipalThread } from "@/components/nodes.thread.principal.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { type Done, useCleanupFlow } from "@/lib/machine.flow.ts";
import { SCAN_POLL_MS, SYSTEM_POLL_MS, emptyTrash, killProcs, killSummary, machineError, restoreBatch, restoreSummary, startScan, stopAllText, stopText, usePoll, type ProcsView } from "@/lib/machine.ts";
import type { ProcRow } from "../../server/machine.types.ts";
import { previewStop, stopOne, stopProcessText } from "@/lib/machine.stop.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";

/** The words of the confirm dialogs. */
const SAY = words(
  {
    stop: "Stop", stopOne: (label: string) => `Stop ${label}?`, stopAll: "Stop all leftovers?", stopPid: (pid: number) => `Stop process ${pid}?`, stopProcess: "Stop process",
    emptyTitle: "Empty the trash?", batchTitle: "Delete this batch?", emptyLabel: "Empty trash", batchLabel: "Delete batch", emptied: "Trash emptied.",
    imagesTitle: "Empty the deleted images?", ok: "OK",
  },
  {
    stop: "Hentikan", stopOne: (label: string) => `Hentikan ${label}?`, stopAll: "Hentikan semua proses sisa?", stopPid: (pid: number) => `Hentikan proses ${pid}?`, stopProcess: "Hentikan proses",
    emptyTitle: "Kosongkan sampah?", batchTitle: "Hapus kelompok ini?", emptyLabel: "Kosongkan sampah", batchLabel: "Hapus kelompok", emptied: "Sampah dikosongkan.",
    imagesTitle: "Kosongkan gambar terhapus?", ok: "OK",
  },
);
const SUBTITLE ="What Claude Code and claude-manager use on this computer. Cleanups go to a trash you can restore for 7 days.";
type Notice = { tone: "success" | "danger"; text: string } | null;
type Ask = { title: string; body: string; label: string; run: () => Promise<Done> } | null;

/** `#/machine`: load, processes, disk use, cleanup and trash. Reads poll; every write goes through one busy flag and one notice. */
export function MachinePage() {
  const readOnly = useWriteStatus().status !== "write";
  const now = useNow(SECOND_TICK_MS);
  const [sysTick, bumpSys] = usePoll(SYSTEM_POLL_MS);
  const [scanOn, setScanOn] = useState(false);
  const [usageTick, bumpUsage] = usePoll(SCAN_POLL_MS, scanOn);
  const [trashTick, bumpTrash] = usePoll(SYSTEM_POLL_MS * 6);
  const sys = useApi<SystemView>("/api/machine/system", {}, sysTick);
  const procs = useApi<ProcsView>("/api/machine/processes", {}, sysTick);
  const [appsTick, bumpApps] = usePoll(APPS_POLL_MS);
  const apps = useApps(appsTick);
  const usage = useApi<UsageView>("/api/machine/usage", {}, usageTick);
  const trash = useApi<TrashView>("/api/machine/trash", {}, trashTick);
  // Not polled: a refetch would reset the paged lists under the owner; it moves after a write and on Retry.
  const [storageTick, setStorageTick] = useState(0);
  const bumpStorage = () => setStorageTick((n) => n + 1);
  const storage = useApi<StorageSummary>(STORAGE_API, {}, storageTick);
  const [cleanImages, setCleanImages] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask>(null);
  useEffect(() => setScanOn(usage.data?.status === "scanning"), [usage.data?.status]);

  // After any write every panel refetches: the process list after a kill, disk numbers and the trash after a cleanup.
  const act = async (fn: () => Promise<Done>) => {
    setBusy(true);
    try { const d = await fn(); setNotice(typeof d === "string" ? { tone: "success", text: d } : d); } catch (e) { setNotice({ tone: "danger", text: machineError(e) }); } finally { setBusy(false); bumpTrash(); bumpUsage(); bumpSys(); bumpStorage(); }
  };
  const clean = useCleanupFlow(act, (text) => setNotice({ tone: "danger", text }));
  const stop = (rows: ProcRow[], title: string, body: string) => setAsk({ title, body, label: SAY().stop, run: async () => { const s = killSummary(await killProcs(rows)); return { tone: s.ok ? "success" : "danger", text: s.text }; } });
  // Stop process: read the command line first so the dialog names pid, command and start time; the server rechecks both on Stop.
  const stopProcess = async (r: ProcRow) => {
    try {
      const look = await previewStop(r.pid);
      setAsk({ title: SAY().stopPid(look.pid), body: stopProcessText(look), label: SAY().stopProcess, run: async () => { const s = killSummary([await stopOne(look)]); return { tone: s.ok ? "success" : "danger", text: s.text }; } });
    } catch (e) { setNotice({ tone: "danger", text: machineError(e) }); }
  };
  const confirmAsk =() => { const a = ask; setAsk(null); if (a) void act(a.run); };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Machine" icon={HardDrive} description={SUBTITLE} />
      {readOnly && <p className="text-xs text-muted-foreground">Read-only dashboard: nothing here can be changed.</p>}
      {notice && <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</NoticeBar>}
      <Async state={sys} what="system load" reload={bumpSys}>{(s) => <SystemPanel sys={s} />}</Async>
      <Async state={procs} what="processes" reload={bumpSys}>
        {(p) => <ProcessesPanel procs={p.procs ?? []} hidden={p.privacy === true} supported={p.supported} readOnly={readOnly} busy={busy} onStop={(r) => stop([r], SAY().stopOne(r.label), stopText(r))} onStopAll={(rows) => stop(rows, SAY().stopAll, stopAllText(rows))} onStopProcess={(r) => void stopProcess(r)} />}
      </Async>
      <Async state={apps} what="apps" reload={bumpApps}>{(v) => <AppsPanel view={v} readOnly={readOnly} onChanged={bumpApps} />}</Async>
      <Async state={usage} what="disk use" reload={bumpUsage}>
        {(u) => <UsagePanel view={u} readOnly={readOnly} busy={busy} now={now} onScan={() => void act(async () => { await startScan(); return "Scan started."; })} onClean={clean.open} />}
      </Async>
      <Async state={trash} what="trash" reload={bumpTrash}>
        {(t) => <TrashPanel view={t} readOnly={readOnly} busy={busy} now={now} onRestore={(id) => void act(async () => restoreSummary(await restoreBatch(id)))}
          onEmpty={(id) => setAsk({ title: id === "all" ? SAY().emptyTitle : SAY().batchTitle, body: trashConfirm(id === "all" ? t.totalBytes : t.batches.find((b) => b.id === id)?.bytes ?? 0), label: id === "all" ? SAY().emptyLabel : SAY().batchLabel, run: async () => { await emptyTrash(id); return SAY().emptied; } })} />}
      </Async>
      <Async state={storage} what="chat images" reload={bumpStorage}>
        {(st) => <StoragePanel summary={st} readOnly={readOnly} busy={busy} now={now} tick={storageTick} onCleanOlder={() => setCleanImages(true)}
          onEmptyTrash={() => setAsk({ title: SAY().imagesTitle, body: emptyTrashText(deletedTotals(st).bytes), label: emptyDeletedLabel(), run: async () => cleanResultText(await runClean(0, "trash")) })} />}
      </Async>
      <StorageCleanDialog open={cleanImages} busy={busy} onCancel={() => setCleanImages(false)} onConfirm={(days) => { setCleanImages(false); void act(async () => cleanResultText(await runClean(days, "all"))); }} />
      <CleanupDialog item={clean.item} older={clean.older} preview={clean.preview} loading={clean.item !== null && clean.preview === null} busy={busy} now={now} onOlder={clean.setOlder} onConfirm={clean.confirm} onCancel={clean.close} />
      <PrincipalThread now={now} />
      <ConfirmDialog open={ask !== null} title={ask?.title ?? ""} body={ask?.body ?? ""} confirmLabel={ask?.label ?? SAY().ok} destructive busy={busy} onCancel={() => setAsk(null)} onConfirm={confirmAsk} />
    </div>
  );
}
