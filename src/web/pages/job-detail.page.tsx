import { useCallback, useRef, useState } from "react";
import { History, Info } from "lucide-react";
import { SignInNow } from "@/components/job.ask.card.tsx";
import { doneOfRun, JobSheet, type JobDone } from "@/components/job.form.tsx";
import { JobDelivery, JobPlace } from "@/components/job.history.tsx";
import { JobRuns } from "@/components/job.runs.tsx";
import { JobToast } from "@/components/job.toast.tsx";
import { JobActions, JobFace, JobLine, ServiceOffStrip, useServiceOff, type JobAction } from "@/components/job.row.tsx";
import { useJobUndo } from "@/components/job.undo.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { isNotFound, useApi } from "@/lib/api.client.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { fmtInt } from "@/lib/format.ts";
import { jobStatusIcon, NAV_ICON } from "@/lib/icon.map.ts";
import { jobButton } from "@/lib/job.sentence.ts";
import { draftOf, fmtNext, fmtTime, jobAction, JOBS_PATH, jobTitle, kindLabel, lastRunText, runNowBusy, runNowLabel, runSummary, spendText, statusOf, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { startCap } from "@/lib/plain.names.ts";
import { isEndless } from "../../jobs/job.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    couldnt: (a: "run" | "pause" | "resume" | "extend" | "delete" | "load" | "save", why: string) =>
      couldnt({ run: "run the job", pause: "pause the job", resume: "resume the job", extend: "extend the job", delete: "delete the job", load: "load the job", save: "save the schedule" }[a], why),
    save: "Save", waits: "Waits for the background service",
    gone: "This scheduled job no longer exists. It may have been deleted.", loading: "Loading…", edit: "Edit", pause: "Pause", resume: "Resume", extend: "Extend 7 days", del: "Delete",
    details: "Details", status: "Status", next: "Next run", last: "Last run", lastPrefix: "Last run: ", noRuns: "No runs yet", project: "Project", runs: "Runs",
    runCount: (runs: number, max: number, failed: number, pausesAt: number) => `${runs} of ${max}; ${failed} failed in a row (pauses at ${pausesAt})`,
    spend: "Spend today", limit: "Time limit per run", minutes: (n: number) => `${n} min`, expires: "Expires", addedBy: "Added by", you: "You", check: "Check command", brief: "Brief", result: "Last result",
  },
  {
    couldnt: (a, why) =>
      COULDNT("id")({ run: "menjalankan tugas terjadwal", pause: "menjeda tugas terjadwal", resume: "melanjutkan tugas terjadwal", extend: "memperpanjang tugas terjadwal", delete: "menghapus tugas terjadwal", load: "memuat tugas terjadwal", save: "menyimpan jadwal" }[a], why),
    save: "Simpan", waits: "Menunggu layanan latar",
    gone: "Tugas terjadwal ini sudah tidak ada. Mungkin sudah dihapus.", loading: "Memuat…", edit: "Ubah", pause: "Jeda", resume: "Lanjutkan", extend: "Perpanjang 7 hari", del: "Hapus",
    details: "Rincian", status: "Status", next: "Jalan berikutnya", last: "Terakhir jalan", lastPrefix: "Terakhir: ", noRuns: "Belum pernah jalan", project: "Proyek", runs: "Riwayat jalan",
    runCount: (runs, max, failed, pausesAt) => `${fmtInt(runs)} dari ${fmtInt(max)}; ${fmtInt(failed)} gagal berturut-turut (dijeda pada ${fmtInt(pausesAt)})`,
    spend: "Biaya hari ini", limit: "Batas waktu sekali jalan", minutes: (n) => `${fmtInt(n)} mnt`, expires: "Berakhir", addedBy: "Ditambahkan oleh", you: "Anda", check: "Perintah cek", brief: "Pengarahan", result: "Hasil terakhir",
  },
);

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex flex-col gap-0.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words text-sm">{children}</dd></div>
);

/** `#/jobs/<id>`: one job, its limits and its run history; edit it in the job sheet, or run it now. */
export function JobDetailPage({ id, dataVersion }: { id: string; dataVersion: number }) {
  const canWrite = useWriteStatus().status === "write";
  const [version, setVersion] = useState(0);
  const tick = dataVersion + version;
  const { data, error } = useApi<{ job: JobView }>(`${JOBS_PATH}/${id}`, {}, tick);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false); // Run now / Send now is out: its button says Sending…
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const acting = useRef(false); // a second press can land before `busy` disables the button
  const [done, setDone] = useState<JobDone | null>(null);
  const closeToast = useCallback(() => setDone(null), []);
  const now = useNow();
  const off = useServiceOff();
  const manager = useManagerLabel();
  const undo = useJobUndo(() => setVersion((n) => n + 1));
  const j = data?.job;

  const act = async (a: JobAction, job: JobView) => {
    if (a === "edit") return setEditing(true);
    if (a === "signin") return setSigningIn(true);
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setRunning(a === "run");
    setProblem(null);
    try {
      const res = await jobAction(a, job.id);
      if (a === "run") setDone(doneOfRun(res));
      if (a === "pause" || a === "resume") undo.answer(a, job);
      if (a === "delete") location.hash = "#/jobs";
      else setVersion((n) => n + 1);
    } catch (e) {
      setProblem(SAY().couldnt(a, e instanceof Error ? e.message : String(e)));
    } finally {
      acting.current = false;
      setBusy(false);
      setRunning(false);
    }
  };
  const t = SAY();
  if (error && !j) return <p role="alert" className="text-sm">{isNotFound(error) ? t.gone : t.couldnt("load", error.message)}</p>;
  if (!j) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  const main = jobButton(j, canWrite); // the same one button as the job's row, filled here
  const btn = (a: JobAction, label: string) => <Button size="sm" variant={a === main ? "default" : "outline"} className="max-sm:min-h-11" disabled={busy} onClick={() => void act(a, j)}>{label}</Button>;
  const status = statusOf(j);
  const draft = draftOf(j);
  const endless = isEndless(j);
  return (
    <div className="flex flex-col gap-4">
      <ServiceOffStrip canStart={canWrite} onStarted={() => setVersion((n) => n + 1)} />
      <PageHeader icon={NAV_ICON.jobs} title={jobTitle(j)} description={<span className="flex flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2"><JobFace j={j} size={20} />{kindLabel(j)}{j.type === "ask" && <JobDelivery deliver={j.deliver} />}</span>
          <JobLine j={j} />
        </span>}
        actions={canWrite && <div className="flex flex-wrap gap-2 max-sm:hidden">
          {draft && !draft.saved && btn("save", t.save)}
          {j.status !== "done" && btn("edit", t.edit)}
          {j.status === "active" && btn("run", busy && running ? runNowBusy(j) : runNowLabel(j))}
          {j.status === "active" && btn("pause", t.pause)}
          {j.status === "paused" && !draft && btn("resume", t.resume)}
          {!endless && (j.status === "active" || j.status === "paused" || j.status === "expired") && btn("extend", t.extend)}
          {btn("delete", t.del)}
        </div>} />
      {/* A phone has no room for that many buttons beside the title: the likeliest one, the rest behind the menu. */}
      {canWrite && <div data-phone-actions className="flex sm:hidden"><JobActions j={j} canWrite onAct={(a, job) => void act(a, job)} busy={busy} onPage /></div>}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      <Panel icon={Info} title={t.details}>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label={t.status}><ToneBadge tone={status.tone} icon={status.icon ?? jobStatusIcon(j)}>{status.text}</ToneBadge></Fact>
          {j.status === "active" && j.nextDueAt && <Fact label={t.next}>{off ? t.waits : fmtNext(j.nextDueAt, now)}</Fact>}
          <Fact label={t.last}>{j.lastRun ? `${lastRunText(j.lastRun, now).replace(t.lastPrefix, "")}. ${runSummary(j, j.lastRun)}` : t.noRuns}</Fact>
          <Fact label={t.project}><JobPlace project={j.project} /></Fact>
          <Fact label={t.runs}>{endless ? fmtInt(j.runs) : t.runCount(j.runs, j.caps.maxRuns, j.failStreak, j.caps.failPause)}</Fact>
          <Fact label={t.spend}>{spendText(j)}</Fact>
          <Fact label={t.limit}>{t.minutes(j.caps.maxRuntimeMin)}</Fact>
          {!endless && <Fact label={t.expires}>{fmtTime(j.expiresAt)}</Fact>}
          <Fact label={t.addedBy}>{j.createdBy === "owner" ? t.you : <span title={j.createdBy}>{j.createdBy.startsWith("manager:") ? startCap(manager(j.createdBy.slice("manager:".length))) : j.createdBy}</span>}</Fact>
          {j.loop?.checkCmd && <Fact label={t.check}><code className="font-mono">{j.loop.checkCmd}</code></Fact>}
          <div className="sm:col-span-2 lg:col-span-3"><Fact label={t.brief}><span className="whitespace-pre-wrap">{j.brief}</span></Fact></div>
          {j.lastResult && <div className="sm:col-span-2 lg:col-span-3"><Fact label={t.result}>{j.lastResult}</Fact></div>}
        </dl>
      </Panel>
      <Panel icon={History} title={t.runs}><JobRuns id={j.id} tick={tick} /></Panel>
      <JobSheet open={editing} editing={j} usedProjects={[j.project]} onClose={() => setEditing(false)}
        onDone={(d) => { setEditing(false); setDone(d); setVersion((n) => n + 1); }} />
      {signingIn && <SignInNow onClose={() => setSigningIn(false)} onDone={() => setVersion((n) => n + 1)} />}
      <JobToast done={done} onClose={closeToast} link={false} />
      {undo.toast}
    </div>
  );
}
