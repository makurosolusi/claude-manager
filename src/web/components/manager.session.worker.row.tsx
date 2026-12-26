import { useState, type ReactNode } from "react";
import { words } from "../../lang/lang.ts";
import { AlertTriangle, Bot, GitBranch } from "lucide-react";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { WatchBadges } from "@/components/worker.watch.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { botName } from "@/lib/bot.persona.ts";
import { fmtInt, fmtRelative, fmtTime } from "@/lib/format.ts";
import { useNow } from "@/lib/now.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import type { WorkerResult, WorkerVerb } from "@/lib/workers.client.ts";
import type { WorkerStatus, WorkerView } from "../../host/workers.types.ts";

const TONE: Record<WorkerStatus, ToneKey> = { running: "info", paused: "warning", stopping: "warning", stopped: "neutral", completed: "success", failed: "danger" };
const BTN = "max-lg:min-h-11 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const SAY = words(
  {
    refused: "Refused", failed: "Failed", outcome: (o: string) => o[0]!.toUpperCase() + o.slice(1),
    summary: (stopped: number, stopping: number, refused: number, failed: number) => `Stopped ${stopped}, stopping ${stopping}, refused ${refused}, failed ${failed}`,
    status: { running: "running", paused: "paused", stopping: "stopping…", stopped: "stopped", completed: "completed", failed: "failed" },
    lastTool: "Last tool:", started: "Started:", ended: "Ended:", result: "Result:", stalled: (min: number) => `Stalled · idle ${min} min`, activity: "Last activity",
    gitOp: "in git op", by: (who: string) => `by ${who}`, pause: "Pause", resume: "Resume", stop: "Stop", pauseWho: (who: string) => `Pause ${who}`, resumeWho: (who: string) => `Resume ${who}`,
    stopWho: (who: string) => `Stop ${who}`, message: "Message via manager", messageWho: (who: string) => `Message via manager: ${who}`, force: "Force stop", forceTitle: "Force stop this helper?",
    forceBody: "It is in the middle of a git operation. Stopping it now can leave a half-finished merge, rebase or lock file in the repository.",
  },
  {
    refused: "Ditolak", failed: "Gagal", outcome: (o) => ({ stopped: "Dihentikan", stopping: "Sedang dihentikan", paused: "Dijeda", resumed: "Dilanjutkan" })[o] ?? o,
    summary: (stopped, stopping, refused, failed) => `Dihentikan ${fmtInt(stopped)}, sedang dihentikan ${fmtInt(stopping)}, ditolak ${fmtInt(refused)}, gagal ${fmtInt(failed)}`,
    status: { running: "berjalan", paused: "dijeda", stopping: "dihentikan…", stopped: "dihentikan", completed: "selesai", failed: "gagal" },
    lastTool: "Tool terakhir:", started: "Mulai:", ended: "Berakhir:", result: "Hasil:", stalled: (min) => `Macet · diam ${fmtInt(min)} mnt`, activity: "Aktivitas terakhir",
    gitOp: "dalam operasi git", by: (who) => `oleh ${who}`, pause: "Jeda", resume: "Lanjutkan", stop: "Hentikan", pauseWho: (who) => `Jeda ${who}`, resumeWho: (who) => `Lanjutkan ${who}`,
    stopWho: (who) => `Hentikan ${who}`, message: "Kirim pesan lewat manager", messageWho: (who) => `Kirim pesan lewat manager: ${who}`, force: "Paksa hentikan", forceTitle: "Paksa hentikan helper ini?",
    forceBody: "Ia sedang di tengah operasi git. Menghentikannya sekarang bisa meninggalkan merge, rebase, atau file lock yang setengah jadi di repository.",
  },
);

/** Whether an outcome is a failure (refused by the guard, or the host hit an error). */
export const isBad = (r: WorkerResult) => r.outcome === "refused" || r.outcome === "error";

/** Result line after an action: a refused or failed outcome shows the host's reason (for an error, its name). */
export function resultText(r: WorkerResult): string {
  if (r.outcome === "refused") return `${SAY().refused}${r.reason ? `: ${r.reason}` : ""}`;
  if (r.outcome === "error") return `${SAY().failed}${r.reason ? `: ${r.reason}` : ""}`;
  return SAY().outcome(r.outcome);
}

/** Stop-all summary, e.g. "Stopped 2, stopping 1, refused 0, failed 1". */
export function stopAllText(r: WorkerResult[]): string {
  const n = (o: WorkerResult["outcome"]) => r.filter((x) => x.outcome === o).length;
  return SAY().summary(n("stopped"), n("stopping"), n("refused"), n("error"));
}

export interface RowProps {
  worker: WorkerView;
  readOnly: boolean;
  busy: boolean;
  /** Inline outcome of the last action on this row: a result or an error text. */
  note?: { text: string; bad: boolean };
  onAct: (verb: WorkerVerb, force?: boolean) => void;
  /** "Message via manager" for a worker that still runs. */
  onMessage?: () => void;
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-w-0 gap-1"><dt className="shrink-0">{label}</dt><dd className="min-w-0 break-words">{children}</dd></div>
);

/** Last tool, start, end and what it reported; a value the host did not report reads "—". */
function Facts({ w }: { w: WorkerView }) {
  return (
    <dl className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      <Fact label={SAY().lastTool}><span className="font-mono">{w.lastTool ?? "—"}</span></Fact>
      <Fact label={SAY().started}><RelativeTime iso={w.startedAt} clock /></Fact>
      <Fact label={SAY().ended}><RelativeTime iso={w.endedAt ?? null} clock /></Fact>
      <Fact label={SAY().result}><span className="whitespace-pre-wrap">{w.result ?? "—"}</span></Fact>
    </dl>
  );
}

/** Amber "Stalled · idle 7 min": the worker's heartbeat went silent. */
const Stalled = ({ w }: { w: WorkerView }) => <ToneBadge tone="warning" icon={AlertTriangle}>{SAY().stalled(w.idleMin ?? 0)}</ToneBadge>;

/** "Last activity 2 min ago" (exact time on hover); the stalled badge replaces it when the worker is stalled and the actions row is hidden. */
function Activity({ w, readOnly }: { w: WorkerView; readOnly: boolean }) {
  const now = useNow();
  if (w.stalled) return readOnly ? <span><Stalled w={w} /></span> : null;
  if (w.lastActiveAt === undefined) return null;
  const iso = new Date(w.lastActiveAt).toISOString();
  return <span className="text-xs text-muted-foreground">{SAY().activity} <time dateTime={iso} title={fmtTime(iso)}>{fmtRelative(iso, now)}</time></span>;
}

/** One background worker: type, what it does, state badge, who changed it, last tool, age, and the buttons its state allows. */
export function WorkerRow({ worker: w, readOnly, busy, note, onAct, onMessage }: RowProps) {
  const [confirm, setConfirm] = useState(false);
  const live = w.status === "running" || w.status === "paused";
  const canResume = w.status === "paused" || (w.status === "stopped" && (w.by === "owner" || w.by === "host"));
  const nick = botName(w.type);
  const who = w.description ? `${nick}: ${w.description}` : nick; // several workers share a role
  return (
    <li className="flex min-w-0 flex-col gap-1 px-4 py-3">
      <span className="flex items-center gap-2 text-sm font-medium">
        <BotIdentity name={w.type} line={nick === w.type ? undefined : w.type} presence={w.status === "running" ? "working" : w.status === "paused" ? "waiting" : undefined} act={w.status === "paused" ? "paused" : undefined} />
        <span className="ml-auto flex shrink-0 gap-1">
          {w.unsafe && live && <ToneBadge tone="warning" icon={GitBranch}>{SAY().gitOp}</ToneBadge>}
          {/* An ended worker (stopped, completed, failed) is history: plain text, no badge. */}
          {live || w.status === "stopping" ? <ToneBadge tone={TONE[w.status]} icon={Bot}>{SAY().status[w.status]}</ToneBadge> : <span className="text-xs font-normal text-muted-foreground">{SAY().status[w.status]}</span>}
        </span>
      </span>
      <span className="text-sm break-words">{w.description || "—"}</span>
      {w.by && <span className="text-xs text-muted-foreground">{SAY().by(w.by)}</span>}
      <Facts w={w} />
      {live && <Activity w={w} readOnly={readOnly} />}
      <WatchBadges w={w} live={live} />
      {!readOnly && (
        <span className="flex flex-wrap gap-2 pt-1">
          {w.status === "running" && <Button size="sm" variant="outline" disabled={busy} aria-label={SAY().pauseWho(who)} onClick={() => onAct("pause")} className={BTN}>{SAY().pause}</Button>}
          {canResume && <Button size="sm" variant="outline" disabled={busy} aria-label={SAY().resumeWho(who)} onClick={() => onAct("resume")} className={BTN}>{SAY().resume}</Button>}
          {live && <Button size="sm" variant="outline" disabled={busy || w.unsafe} aria-label={SAY().stopWho(who)} onClick={() => onAct("stop")} className={BTN}>{SAY().stop}</Button>}
          {live && onMessage && <Button size="sm" variant="outline" aria-label={SAY().messageWho(who)} onClick={onMessage} className={BTN}>{SAY().message}</Button>}
          {live && w.stalled && <Stalled w={w} />}
          {live && w.unsafe && <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(true)} className={BTN}>{SAY().force}</Button>}
        </span>
      )}
      {w.lastNote && !note && <span className="text-xs break-words text-tone-warning-fg">{w.lastNote}</span>}
      {note && <span role="status" className={note.bad ? "text-xs break-words text-tone-danger-fg" : "text-xs break-words text-muted-foreground"}>{note.text}</span>}
      {confirm && (
        <ConfirmDialog
          open
          destructive
          title={SAY().forceTitle}
          body={SAY().forceBody}
          confirmLabel={SAY().force}
          onConfirm={() => { setConfirm(false); onAct("stop", true); }}
          onCancel={() => setConfirm(false)}
        />
      )}
    </li>
  );
}
