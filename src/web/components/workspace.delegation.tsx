import { useState } from "react";
import { Check, ChevronRight, FileDiff, PanelRight } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { delegationAnchor } from "@/components/workspace.activity.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { MentionText } from "@/components/workspace.mention.chips.tsx";
import { Prose } from "@/components/workspace.message.tsx";
import { Elapsed, Face, STATE_TONE } from "@/components/workspace.team.tsx";
import { StateLead, WorkerTree } from "@/components/workspace.worker.tree.tsx";
import { ActMark } from "@/components/act.mark.tsx";
import { TopicOpen } from "@/components/topic.tag.tsx";
import { actOfTool } from "@/lib/act.ts";
import { onlyTopic, type CallTopics } from "@/lib/answer.topic.ts";
import type { Handoff } from "@/lib/answer.shape.ts";
import { fmtInt, fmtTokens, fmtUsd, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { mentionToken } from "@/lib/workspace.mention.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { delegationOf, taskText, type BotState } from "@/lib/workspace.team.ts";
import { cardStateOf, childrenOf, runningUnder, useWorkerLog } from "@/lib/workspace.workers.ts";
import { noteLine, noteState, type TaskNote } from "@/lib/workspace.notify.ts";
import { changesOfWorker, fmtSpan, stepWords } from "@/lib/workspace.turn.ts";

const SUMMARY = "group flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden";

/** What the cards read besides the call: the change history, each bot's spend in this chat, and where a file or change opens. */
export interface CardContext {
  pool?: readonly PoolAgent[];
  entries?: readonly ChangeEntry[];
  spend?: Record<string, { usd: number }>;
  onOpenFile?: (path: string) => void;
  onOpenChanges?: (entryId: string) => void;
  /** Privacy mode (undefined until known): task lines show paths by their last part only. */
  hidePaths?: boolean;
  /** Every worker of the chat (nested ones too), for the tree under each card. */
  workers?: readonly WorkerView[] | null;
  groups?: readonly WorkerGroup[];
  /** Opens a worker's live panel. */
  onOpenWorker?: (taskId: string) => void;
  /** The newest `<task-notification>` of each card, by Agent call id. */
  notes?: ReadonlyMap<string, TaskNote>;
  /** Who the workers report to, for the Done tooltip. */
  manager?: string;
  /** Where a worker's log is read (host chat or session files); absent = no inline steps. */
  logFor?: (w: WorkerView) => { managerId: string; terminal: boolean };
}

/** Steps an open card shows inline while its worker runs. */
export const CARD_STEPS = 5;

const SAY = words(
  {
    done: "Done", reported: (manager: string | undefined) => `Finished and reported back to ${manager ?? "the manager"}`, delegated: "Delegated to", files: (n: number) => plural(n, "file"),
    tokens: (n: string) => `${n} tokens`, waitingOn: (n: number) => `Waiting on ${plural(n, "helper")}`, waiting: "Waiting on helpers", openLive: (nick: string) => `Open ${nick}'s live view`,
    now: "Now", lastStep: "Last step", steps: "Steps", took: "Took", cost: "Cost", spend: (nick: string) => `${nick}'s spend in this chat`,
    background: (nick: string) => `${nick} works in the background; its steps show here once the host lists it.`, reports: (nick: string) => `${nick}'s steps show here once it reports them.`,
    latest: "Latest steps", touched: "Files touched", openChanges: "Open changes", result: "Result",
  },
  {
    done: "Selesai", reported: (manager) => `Selesai dan sudah dilaporkan ke ${manager ?? "manager"}`, delegated: "Diserahkan ke", files: (n) => `${fmtInt(n)} file`,
    tokens: (n) => `${n} token`, waitingOn: (n) => `Menunggu ${fmtInt(n)} helper`, waiting: "Menunggu helper", openLive: (nick) => `Buka tampilan langsung ${nick}`,
    now: "Sekarang", lastStep: "Langkah terakhir", steps: "Langkah", took: "Lama", cost: "Biaya", spend: (nick) => `Biaya ${nick} di chat ini`,
    background: (nick) => `${nick} bekerja di latar belakang; langkahnya muncul di sini setelah host mencatatnya.`, reports: (nick) => `Langkah ${nick} muncul di sini setelah dilaporkan.`,
    latest: "Langkah terbaru", touched: "File yang diubah", openChanges: "Buka perubahan", result: "Hasil",
  },
);

/** "✓ Done": a status, not a button (plain text, no pill), with who it reported to on hover. */
const DoneStatus = ({ manager }: { manager?: string }) => (
  <span title={SAY().reported(manager)} className="inline-flex items-center gap-1 text-xs font-medium text-tone-success-fg">
    <Check aria-hidden className="size-3" strokeWidth={3} />{SAY().done}
  </span>
);

/** One hand-off: the bot's face and name, its task and live state; opens to its steps, the files it touched, its cost and its result. */
export function DelegatedCard({ call, worker, steps, ctx = {}, topic }: { call: ToolCall; worker?: WorkerView; steps?: WorkerGroup; ctx?: CardContext; topic?: Topic }) {
  const d = delegationOf(call)!;
  const kids = childrenOf(call.id, ctx.workers ?? null);
  const waiting = runningUnder(call.id, ctx.workers ?? null).length;
  // A worker that handed back while its own workers still run is waiting on them, not done (Claude Code: "waiting on 2 subagents").
  const note = ctx.notes?.get(call.id);
  const said = note ? noteState(note) : null;
  // The worker's notification is newer than the list: completed = done, waiting on its own background work = waiting.
  const own: BotState = said === "waiting" ? "done" : said ?? cardStateOf(call, worker);
  const waitingOwn = said === "waiting";
  const state: BotState = own === "done" && (waiting > 0 || waitingOwn) ? "working" : own;
  const s = STATE_TONE[state];
  const nick = personaFor(d.bot, ctx.pool).nickname;
  const took = worker?.endedAt ? Date.parse(worker.endedAt) - Date.parse(worker.startedAt) : null;
  const entry = worker && ctx.entries ? changesOfWorker(worker, ctx.entries) : undefined;
  const spend = ctx.spend?.[d.bot]?.usd;
  const task = taskText(stripTaskId(d.task), ctx.hidePaths);
  // The live step: the worker's own events first (the page sees each one), else the host's list as of its last refetch.
  const now = own === "working" ? stepWords(steps?.lastTool ?? worker?.lastTool) : null;
  // Open and running: its last few steps inline, re-read whenever the worker moves (never polled).
  const [open, setOpen] = useState(false);
  const where = worker && state === "working" && open ? ctx.logFor?.(worker) : undefined;
  const log = useWorkerLog(where?.managerId ?? "", where ? worker!.taskId : undefined, `${worker?.lastActiveAt ?? ""}:${worker?.tokens ?? ""}:${worker?.lastTool ?? ""}:${steps?.count ?? ""}`, undefined, where?.terminal);
  const recent = where && log.state === "ready" ? (log.log?.steps ?? []).slice(-CARD_STEPS) : [];
  const t = SAY();
  const phone = usePhone();
  return (
    <details id={delegationAnchor(call.id)} onToggle={(e) => setOpen(e.currentTarget.open)} className="min-w-0 scroll-mt-24 rounded-xl bg-card motion-safe:transition-colors">
      <summary className={SUMMARY}>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90 motion-safe:transition-transform" />
        <Face role={d.bot} size={26} act={state === "working" ? actOfTool(steps?.lastTool ?? worker?.lastTool) : undefined} />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate"><span className="sr-only">{t.delegated} </span><span className="font-medium">{nick}</span>{nick !== d.bot && <span className="text-muted-foreground"> · {d.bot}</span>}{d.worker && <span className="text-muted-foreground"> · {d.worker}</span>}</span>
          {task && <span className="truncate text-xs text-muted-foreground">{task}</span>}
          {/* One line for both, kept blank between two steps: the card keeps its height while the helper works. */}
          {(now || note || state === "working") && <span className={`truncate text-xs ${now ? "text-tone-info-fg" : "text-muted-foreground"}`}>{now ? `${now}…` : note ? noteLine(note, d.worker ?? worker?.name ?? nick) : " "}</span>}
          {/* Its click opens the request, not the card. */}
          {topic && <span data-topic={topic.id} onClick={(e) => e.preventDefault()} className="mt-0.5 flex w-fit max-w-full text-xs text-muted-foreground select-none"><TopicOpen topic={topic} hidePaths={ctx.hidePaths} /></span>}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {entry && entry.files.length > 0 && <span className="max-sm:hidden">{t.files(entry.files.length)}</span>}
          {took !== null && took >= 0 && <span className="max-sm:hidden">{fmtSpan(took)}</span>}
          {worker?.tokens !== undefined && <span className="max-sm:hidden">{t.tokens(fmtTokens(worker.tokens))}</span>}
          {state === "done" ? <DoneStatus manager={ctx.manager} /> : <ToneBadge tone={s.tone} lead={own === "done" ? <ActMark act="helpers" still /> : <StateLead state={state} tool={steps?.lastTool ?? worker?.lastTool} />}>{own === "done" ? (waiting > 0 ? t.waitingOn(waiting) : t.waiting) : state !== "working" || !worker ? s.label : phone ? <><span className="sr-only">{s.label} </span><Elapsed since={worker.startedAt} /></> :<>{s.label} · <Elapsed since={worker.startedAt} /></>}</ToneBadge>}
          {worker && ctx.onOpenWorker && <button type="button" aria-label={t.openLive(nick)} onClick={(e) => { e.preventDefault(); ctx.onOpenWorker!(worker.taskId); }} className={`inline-flex size-7 items-center justify-center rounded-md hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}><PanelRight aria-hidden className="size-4" /></button>}
        </span>
      </summary>
      {kids.length > 0 && <div className="px-3 pb-2"><WorkerTree list={kids} ctx={{ workers: ctx.workers ?? null, groups: ctx.groups, pool: ctx.pool, hidePaths: ctx.hidePaths, onOpenWorker: ctx.onOpenWorker }} /></div>}
      <div className="flex flex-col gap-3 border-t px-3 py-2.5 text-xs text-muted-foreground">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {now && <><dt>{t.now}</dt><dd className="text-foreground">{now}</dd></>}
          {worker?.lastTool && state !== "working" && <><dt>{t.lastStep}</dt><dd>{stepWords(worker.lastTool)}</dd></>}
          {steps && <><dt>{t.steps}</dt><dd className="tabular-nums">{steps.count}</dd></>}
          {took !== null && took >= 0 && <><dt>{t.took}</dt><dd className="tabular-nums">{fmtSpan(took)}</dd></>}
          {spend !== undefined && <><dt>{t.cost}</dt><dd className="tabular-nums" title={t.spend(nick)}>{fmtUsd(spend)}</dd></>}
          {!worker && !steps && <><dt>{t.steps}</dt><dd>{state === "working" ? t.background(nick) : t.reports(nick)}</dd></>}
        </dl>
        {recent.length > 0 && (
          <ol aria-label={t.latest}className="flex flex-col gap-1">
            {recent.map((st, i) => (
              <li key={i} className="truncate">{st.kind === "tool" ? <><span className="font-medium text-foreground">{st.name}</span> {taskText(st.input, ctx.hidePaths)}</> : taskText(st.text, ctx.hidePaths)}</li>
            ))}
          </ol>
        )}
        {entry && entry.files.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <p className="flex items-center gap-2 font-medium text-foreground">{t.touched} <span className="font-normal text-muted-foreground tabular-nums">+{entry.added} −{entry.removed}</span>
              {ctx.onOpenChanges && <button type="button" onClick={() => ctx.onOpenChanges!(entry.id)} className={`ml-auto inline-flex h-7 items-center gap-1 rounded-md px-2 hover:bg-accent hover:text-foreground max-sm:h-11 ${FOCUS}`}><FileDiff aria-hidden className="size-3.5" />{t.openChanges}</button>}
            </p>
            <p className="leading-7"><MentionText text={entry.files.map((f) => mentionToken(f.path) ?? "").join("")} onOpen={ctx.onOpenFile} /></p>
          </div>
        )}
        {(worker?.result ?? note?.result) && (
          <div className="flex flex-col gap-1 rounded-lg bg-muted/50 p-2.5">
            <p className="font-medium text-foreground">{t.result}</p>
            <div className="line-clamp-[12] text-foreground [&_*]:text-sm"><Prose text={(worker?.result ?? note?.result)!} /></div>
          </div>
        )}
      </div>
    </details>
  );
}

/** The delegation cards of one reply. */
export function DelegatedCards({ handoffs, groups, ctx, about }: { handoffs: readonly Handoff[]; groups: WorkerGroup[]; ctx?: CardContext; about?: CallTopics }) {
  if (handoffs.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {handoffs.map(({ call, worker }) => <DelegatedCard key={call.id} call={call} worker={worker} steps={groups.find((g) => g.parentToolUseId === call.id)} ctx={ctx} topic={onlyTopic(about, call.id)} />)}
    </div>
  );
}
