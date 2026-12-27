import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, Check, CircleStop, FileText, ListChecks, RefreshCw, X } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { SubagentStep } from "../../managers/subagent.read.ts";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { delegationAnchor } from "@/components/workspace.activity.tsx";
import { flyFrom, shownRect } from "@/lib/move.ts";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Prose } from "@/components/workspace.message.tsx";
import { Elapsed, Face, STATE_TONE } from "@/components/workspace.team.tsx";
import { StateLead, WorkerTree } from "@/components/workspace.worker.tree.tsx";
import { WorkerRelay } from "@/components/workspace.worker.relay.tsx";
import { actOfTool } from "@/lib/act.ts";
import { noteReason } from "@/lib/chat.tool.line.ts";
import { fmtTokens } from "@/lib/format.ts";
import { listWorkers, workerAction, workerErrorText } from "@/lib/workers.client.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { botStateOf, taskText } from "@/lib/workspace.team.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";
import { childrenOf, useWorkerLog, workerLabel } from "@/lib/workspace.workers.ts";
import { takeEscape } from "@/lib/escape.ts";
import { useReturnFocus } from "@/lib/focus.return.ts";
import { SideView, type ViewPlace } from "@/components/workspace.side.view.tsx";
import { words } from "../../lang/lang.ts";

interface Props {
  managerId: string;
  worker: WorkerView;
  workers: readonly WorkerView[] | null;
  groups: readonly WorkerGroup[];
  pool?: readonly PoolAgent[];
  hidePaths?: boolean;
  /** No Stop button: a read-only dashboard, or a session the host does not own. */
  readOnly: boolean;
  /** A worker of a session in the owner's terminal: its log comes from the terminal route. */
  terminal?: boolean;
  onClose: () => void;
  onOpenWorker: (taskId: string) => void;
  onWorkers?: (list: WorkerView[]) => void;
  /** The chat's manager name: shows "Message <bot>" (sent through it) for a running worker. */
  relayVia?: string;
  place?: ViewPlace;
}

const H = "flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase";
const H_ICON = "size-3.5 shrink-0";

const SAY = words(
  {
    failed: "failed", noOutput: "(no output)", running: "Running…", view: (nick: string) => `${nick}'s live view`, tokens: (n: string) => `${n} tokens`, refresh: "Refresh", close: "Close",
    stopping: "Stopping…", stop: (nick: string) => `Stop ${nick}`, helpers: "Helpers it started", loading: "Loading its steps…", unread: (why: string) => `Could not read its steps: ${why}`,
    none: "No transcript yet. Its steps show here once Claude Code writes them.", brief: "Brief", steps: (cut: boolean) => `Steps${cut ? " (latest)" : ""}`, final: "Final report",
  },
  {
    failed: "gagal", noOutput: "(tanpa keluaran)", running: "Sedang berjalan…", view: (nick) => `Tampilan langsung ${nick}`, tokens: (n) => `${n} token`, refresh: "Muat ulang", close: "Tutup",
    stopping: "Menghentikan…", stop: (nick) => `Hentikan ${nick}`, helpers: "Helper yang dijalankannya", loading: "Memuat langkahnya…", unread: (why) => `Langkahnya tidak bisa dibaca: ${why}`,
    none: "Belum ada transkrip. Langkahnya muncul di sini setelah Claude Code menuliskannya.", brief: "Arahan", steps: (cut) => `Langkah${cut ? " (terbaru)" : ""}`, final: "Laporan akhir",
  },
);

/** One step of the log: a message, or a tool call with its input and short result. An error is a grey note; red only when it `failed` the worker. */
export function WorkerStep({ s, hide, failed = false }: { s: SubagentStep; hide?: boolean; failed?: boolean }) {
  if (s.kind === "text") return <li className="text-sm [&_*]:text-sm"><Prose text={taskText(s.text, hide)} /></li>;
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-md bg-foreground/[0.04] px-2 py-1.5 text-xs">
      <span className="truncate"><span className="font-medium">{s.name}</span> <span className="text-muted-foreground">{taskText(s.input, hide)}</span></span>
      {s.isError && <span className={failed ? "text-tone-danger-fg" : "text-muted-foreground"}>{failed ? SAY().failed : noteReason({ name: s.name, preview: s.result })}</span>}
      {s.result !== undefined && <span className={`line-clamp-4 break-words whitespace-pre-wrap ${s.isError && failed ? "text-tone-danger-fg" : "text-muted-foreground"}`}>{s.result ? taskText(s.result, hide) : SAY().noOutput}</span>}
      {s.result === undefined && <span className="text-tone-info-fg">{SAY().running}</span>}
    </li>
  );
}

/**
 * A worker's live view beside the chat: its brief, tool calls with short results, its messages and final report, plus the
 * workers it started. It reloads on the worker's own events and list refetches (no polling); Refresh reads it now.
 */
export function WorkerPanel({ managerId, worker: w, workers, groups, pool, hidePaths, readOnly, terminal, onClose, onOpenWorker, onWorkers, relayVia, place }: Props) {
  const group = groups.find((g) => g.parentToolUseId === w.toolUseId);
  const [manual, setManual] = useState(0);
  const log = useWorkerLog(managerId, w.taskId, `${w.status}:${w.tokens ?? ""}:${w.endedAt ?? ""}:${group?.count ?? ""}:${group?.lastTool ?? ""}:${manual}`, undefined, terminal);
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useReturnFocus();
  useEffect(() => { close.current?.focus(); }, [w.taskId]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (takeEscape(e)) onClose(); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [onClose]);
  // The header's face comes from the helper's card in the chat, when that one is in sight.
  const flyFace = useCallback((header: HTMLElement | null) => {
    if (!header || !w.toolUseId) return;
    const card = document.getElementById(delegationAnchor(w.toolUseId));
    flyFrom(header.firstElementChild as HTMLElement, shownRect(card?.querySelector("summary > :nth-child(2)")), { scale: true });
  }, [w.toolUseId]);
  const state = botStateOf(w.status);
  const tone = STATE_TONE[state];
  const nick = personaFor(w.type, pool).nickname;
  const kids = w.toolUseId ? childrenOf(w.toolUseId, workers) : [];
  const stop = () => {
    setStopError(null);
    setStopping(true);
    workerAction(managerId, w.taskId, "stop")
      .then(() => listWorkers(managerId).then((r) => onWorkers?.(r.workers)))
      .catch((e: unknown) => setStopError(workerErrorText(e)))
      .finally(() => setStopping(false));
  };
  const l = log.state === "ready" ? log.log : null;
  // Only a worker that ended as failed has a step that stopped it: its last tool call.
  const lastStep = state === "failed" ? l?.steps.findLast((s) => s.kind === "tool") : undefined;
  const t = SAY();
  return (
    <SideView place={place} label={t.view(nick)} overlayWidth="w-[min(480px,100vw)]">
      <header ref={flyFace} className="flex items-start gap-3 border-b p-3">
        <Face role={w.type} size={32} act={state === "working" ? actOfTool(group?.lastTool ?? w.lastTool) : undefined} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="truncate text-sm font-semibold">{nick} <span className="font-normal text-muted-foreground">· {w.type}</span></h2>
          <p className="truncate text-xs text-muted-foreground">{taskText(workerLabel(w), hidePaths)}</p>
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
            <ToneBadge tone={tone.tone} lead={<StateLead state={state} tool={group?.lastTool ?? w.lastTool} />}>{tone.label}</ToneBadge>
            {state === "working" ? <Elapsed since={w.startedAt} /> : w.endedAt && <span>{fmtSpan(Date.parse(w.endedAt) - Date.parse(w.startedAt))}</span>}
            {(l?.tokens ?? w.tokens) != null && <span>{t.tokens(fmtTokens((l?.tokens ?? w.tokens)!))}</span>}
          </p>
        </div>
        <button type="button" aria-label={t.refresh}onClick={() => setManual((n) => n + 1)} className={`inline-flex size-8 items-center justify-center rounded-md hover:bg-accent max-sm:size-11 ${FOCUS}`}><RefreshCw aria-hidden className="size-4" /></button>
        <button ref={close} type="button" aria-label={t.close} onClick={onClose} className={`inline-flex size-8 items-center justify-center rounded-md hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-4" /></button>
      </header>
      {state === "working" && !readOnly && (
        <div className="flex flex-col gap-1 border-b px-3 py-2">
          <Button size="sm" variant="outline" busy={w.status === "stopping" && "run"} disabled={stopping || w.status === "stopping"} onClick={stop} className="self-start"><CircleStop aria-hidden className="size-4" />{w.status === "stopping" ? t.stopping : t.stop(nick)}</Button>
          {stopError && <p role="alert" className="text-xs text-tone-danger-fg">{stopError}</p>}
        </div>
      )}
      {relayVia && state === "working" && <WorkerRelay managerId={managerId} manager={relayVia} worker={w} nick={nick} terminal={!!terminal} readOnly={readOnly} />}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3" aria-live="polite" aria-busy={log.state === "loading"}>
        {kids.length > 0 && <section className="flex flex-col gap-1"><h3 className={H}><Bot aria-hidden className={H_ICON} />{t.helpers}</h3><WorkerTree list={kids} ctx={{ workers, groups, pool, hidePaths, onOpenWorker }} /></section>}
        {log.state === "loading" && <p className="text-sm text-muted-foreground">{t.loading}</p>}
        {log.state === "error" && <p role="alert" className="text-sm text-tone-danger-fg">{t.unread(log.message)}</p>}
        {log.state === "ready" && !l && <p className="text-sm text-muted-foreground">{t.none}</p>}
        {l?.prompt && <section className="flex flex-col gap-1"><h3 className={H}><FileText aria-hidden className={H_ICON} />{t.brief}</h3><div className="line-clamp-[10] rounded-md bg-muted/50 p-2 text-sm [&_*]:text-sm"><Prose text={taskText(l.prompt, hidePaths)} /></div></section>}
        {l && l.steps.length > 0 && (
          <section className="flex flex-col gap-1">
            <h3 className={H}><ListChecks aria-hidden className={H_ICON} />{t.steps(l.truncated)}</h3>
            <ol className="flex flex-col gap-1.5">{l.steps.map((s, i) => <WorkerStep key={s.kind === "tool" ? s.id : `t${i}`} s={s} hide={hidePaths} failed={s === lastStep} />)}</ol>
          </section>
        )}
        {l?.final && state !== "working" && <section className="flex flex-col gap-1"><h3 className={H}><Check aria-hidden className={H_ICON} />{t.final}</h3><div className="rounded-md bg-muted/50 p-2 text-sm [&_*]:text-sm"><Prose text={taskText(l.final, hidePaths)} /></div></section>}
      </div>
    </SideView>
  );
}
