import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { QueuedLine } from "@/components/workspace.queue.tsx";
import { useKeptRows } from "@/lib/draw.kept.ts";
import { retryNote } from "@/lib/claude.retry.ts";
import type { AttachmentRef } from "../../attachments/attachments.types.ts";
import type { Card } from "../../board/board.types.ts";
import type { MessageFate } from "../../board/journey.types.ts";
import { NewLine } from "@/components/workspace.answer.scroll.tsx";
import { FateLine } from "@/components/workspace.fate.tsx";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { parsePeer } from "../../managers/peer.message.ts";
import type { Approval } from "../../host/approvals.ts";
import { EvidenceLine, LookLine, ResultLine, RiskFold, StoppedLine } from "@/components/answer.parts.tsx";
import type { CheckedReport } from "../../server/checked.api.ts";
import { evidenceOf } from "@/lib/answer.evidence.ts";
import { riskLine } from "@/lib/answer.risk.ts";
import { AnsweredLine, BlockedRow, messageAnchor, settledText } from "@/components/approval.parts.tsx";
import { isStopMark, LONG_ANSWER, lookReason, mayHaveChanged, placeAnswered, resultLine } from "@/lib/answer.facts.ts";
import { replyEntry } from "@/lib/workspace.changes.ts";
import { PeerLines } from "@/components/chat.peer.tsx";
import { ToolGroup } from "@/components/chat.tool.group.tsx";
import { SystemMessage, type SysCtx } from "@/components/chat.system.tsx";
import { SystemRow } from "@/components/manager.chat.list.tsx";
import type { Earlier, PendingSend } from "@/components/manager.session.actions.tsx";
import { isHostNote, olderThanLive, type ChatView } from "@/components/manager.session.model.tsx";
import { isInjected, noteLine, noteWho, notesByCard } from "@/lib/workspace.notify.ts";
import { DelegatedCard, DelegatedCards, type CardContext } from "@/components/workspace.delegation.tsx";
import { MentionText } from "@/components/workspace.mention.chips.tsx";
import { Prose, ThoughtRow, UserBubble, withSentNames } from "@/components/workspace.message.tsx";
import { PictureContext, PictureText } from "@/components/chat.picture.mark.tsx";
import { SentText } from "@/components/pointing.chip.tsx";
import { pictureTrail } from "@/lib/picture.trail.ts";
import { WorkCard } from "@/components/work.card.tsx";
import { PlanCard } from "@/components/workspace.plan.tsx";
import { ReplyFooter, TeamRecap } from "@/components/workspace.reply.tsx";
import { SpeakerLine } from "@/components/workspace.speaker.tsx";
import { titleText } from "../../control/message.mark.ts";
import { MESSAGE_ATTR } from "@/lib/chat.keys.ts";
import { toolRuns } from "@/lib/chat.runs.ts";
import { isForManager } from "@/lib/chat.system.ts";
import { BLOCKED_PREFIX, blockedReason, messagesById, type ChatState } from "@/lib/managers.model.ts";
import { replySegments } from "@/lib/workspace.model.ts";
import { CLAUDE_SPEAKER, speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import { planOf } from "@/lib/workspace.plan.ts";
import { delegationOf, earlierCalls, taskText, workingNow } from "@/lib/workspace.team.ts";
import { botNamesOf, callsOf, outcomeOf, recapOf, repliesOf, spanOf, summaryOf, toolTally, totalsOf, workersOf, type Mood, type Reply }from "@/lib/workspace.turn.ts";

/** Rows far off screen skip layout and paint; the size hint keeps the scrollbar steady. */
const ROW = "group/reply [content-visibility:auto] [contain-intrinsic-size:auto_120px]";

const PENDING_ACT = "ml-2 underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

const allIds =(ids: string[], extra?: string[]) => (extra ? [...ids, ...extra] : ids);

/** Enough of his message to know it by in a screen reader's list of headings. */
const HEAD_CHARS = 60;
const yourWords = (text: string): string => { const t = titleText(text).replace(/(^|\s)@(?=\S)/g, "$1").replace(/\s+/g, " ").trim(); return t ? `You: ${t.length > HEAD_CHARS ? `${t.slice(0, HEAD_CHARS)}…` : t}` : "You"; };
/** The heading of a message, for a screen reader only: it jumps from one to the next. Left out of what he selects and copies. */
const MessageHead = ({ words }: { words: string }) => <h2 className="sr-only select-none">{words}</h2>;

/** How long each reply was thought about, measured on the streaming text (the finished message no longer carries its thinking). */
export function useThoughts(streaming: ChatState["streaming"]): Record<string, { ms: number; text: string }> {
  const [done, setDone] = useState<Record<string, { ms: number; text: string }>>({});
  const started = useRef<Record<string, { at: number; text: string }>>({});
  useEffect(() => {
    const now = Date.now();
    const finish = (id: string) => {
      const s = started.current[id];
      if (!s) return;
      delete started.current[id];
      setDone((d) => ({ ...d, [id]: { ms: now - s.at, text: s.text } }));
    };
    for (const [id, s] of Object.entries(streaming)) {
      if (s.thinking && !started.current[id]) started.current[id] = { at: now, text: s.thinking };
      else if (s.thinking && started.current[id]) started.current[id]!.text = s.thinking;
      if (s.text) finish(id);
    }
    for (const id of Object.keys(started.current)) if (!(id in streaming)) finish(id);
  }, [streaming]);
  return done;
}

/** Who answers and what the replies can reach: the team's faces, the change history, where files open, the composer. */
export interface Crew extends CardContext {
  speaker: Speaker;
  /** The team's bots, for "Ask a bot to follow up…". */
  roster?: readonly string[];
  /** The Work board's closing card of the last turn; shown under the last finished reply. */
  card?: Card | null;
  /** The helpers' reports that were checked. */
  checked?: readonly CheckedReport[];
  /** The model the chat runs on. */
  model?: string;
  /** The manager's state while the last reply is live (its face reacts). */
  mood?: Mood;
  onAsk?: (text: string) => void;
  /** True for a project path that exists, so a bare `@Makefile` shows as a chip. */
  known?: (path: string) => boolean;
  entries?: readonly ChangeEntry[];
  pool?: readonly PoolAgent[];
}

interface Props {
  view: ChatView;
  earlier: Earlier;
  onLoadEarlier: () => void;
  hasTranscript: boolean;
  pending: PendingSend[];
  onDismissPending: (key: string) => void;
  /** Sends a failed message again under its own key, or takes it back into the message box; absent where nothing can be sent. */
  onRetryPending?: (key: string) => void;
  onEditPending?: (key: string) => void;
  /** Asks for a waiting message back (`change`: into the message box); absent where nothing can be sent. */
  onTakeBack?: (key: string, change: boolean) => void;
  /** Answered approval cards and restart rows, after the messages. */
  after?: ReactNode;
  /** A turn is in flight (the page decides: a chat whose child died is not running, whatever its last event said). */
  running: boolean;
  /** Shown in the footer of each reply; `userUuid` is the owner message that started it. The rows are drawn again when it is another function: keep it the same while it shows the same. */
  footer?: (userUuid: string) => ReactNode;
  /** Sends a question again; offered under the last reply while nothing runs. */
  onRetry?: (text: string) => void;
  /** Puts it back in the message box instead, when the reply before changed files: real work is not repeated by one press. */
  onRefill?: (text: string) => void;
  /** Answered approvals; each stands at the step it was asked for. */
  answered?: readonly Approval[];
  crew?: Crew;
  /** Name of the connection this chat runs on; the retry note names it and says where to fix it. */
  connection?: string | null;
  /** What system cards need: approvals, device names, read-only. */
  sys?: SysCtx;
  /** What became of his messages that are a request (the board's). */
  fates?: readonly MessageFate[];
  /** The message "New" stands before; none when all is read. */
  newAt?: string | null;
}

/** The conversation: owner bubbles on the right (mentions as file chips); each reply opens with who answered and who it went to,
 *  the plan, then text, tool steps and hand-off cards in stream order, and ends with the team recap and a footer. */
export function ChatThread({ view, earlier, onLoadEarlier, hasTranscript, pending, onDismissPending, onRetryPending, onEditPending, onTakeBack, after, running, footer, onRetry, onRefill, answered = [], crew = { speaker: CLAUDE_SPEAKER }, connection, sys, fates = [], newAt }: Props) {
  const { chat } = view;
  const thoughts = useThoughts(chat.streaming);
  // While an answer streams only `chat.streaming` changes: what is read from the messages is kept, and so are the rows drawn from it.
  const keep = useKeptRows();
  const byId = messagesById(chat.messages);
  const older = useMemo(() => olderThanLive(earlier.items, chat), [earlier.items, chat.messages]);
  // Every earlier item, not only the rows shown: the memo then changes only with the page of history or the worker list.
  const earlierCards = useMemo(() => earlierCalls(earlier.items, view.workerViews), [earlier.items, view.workerViews]);
  // Worker notifications attach to their card; one no card claims shows as a single event line, never an owner bubble.
  const notes = useMemo(() => notesByCard([...earlier.items, ...chat.messages].filter((m) => m.role === "user"), view.workerViews), [earlier.items, chat.messages, view.workerViews]);
  // The page hands these over anew on every render. The rows keep the first one they were drawn with, so it asks for the newest.
  const now = useRef(crew);
  now.current = crew;
  const askLatest = useCallback((text: string) => now.current.onAsk?.(text), []);
  const openLatest = useCallback((task: string) => now.current.onOpenWorker?.(task), []);
  const onAsk = crew.onAsk && askLatest;
  const ctx = { ...crew, onOpenWorker: crew.onOpenWorker && openLatest, notes: notes.byCard, manager: speakerName(crew.speaker) };
  /** A machine-written user turn: a peer's collapsed line, its loose event line, or nothing. */
  const injected = (m: { id: string; text: string }) => { const n = notes.loose.get(m.id); return n ? <SystemRow text={noteLine(n, noteWho(n))} /> : parsePeer(m.text) && <PeerLines text={m.text} workers={view.workerViews} />; };
  const streaming = Object.entries(chat.streaming);
  const replies = useMemo(() => repliesOf(chat.messages), [chat.messages]);
  const replyOf = useMemo(() => new Map(replies.flatMap((r) => r.ids.map((id) => [id, r] as const))), [replies]);
  const last = chat.messages.at(-1);
  const lastReply = replies.at(-1);
  const working = new Set(workingNow(view.workerViews).map((w) => w.type));
  const userText = (id: string | null) => (id === null ? undefined : byId.get(id)?.text);
  const asked = onRetry && !running && streaming.length === 0 && last?.role === "assistant" ? userText(lastReply?.user ?? null) : undefined;
  const retryText = asked && !isInjected(asked) ? asked : undefined; // never send a machine's words again as the owner's
  /** All of a reply's text, for Copy. */
  const replyText = (ids: string[]) => ids.map((id) => byId.get(id)?.text ?? "").filter(Boolean).join("\n\n");
  const toolsOf = (ids: string[]) => ids.flatMap((t) => (chat.tools[t] ? [chat.tools[t]!] : []));
  // Tool-only messages fold into the call group before them, so five calls read as one block, not five rows with gaps.
  const liveRuns = useMemo(() => toolRuns(chat.messages, { lastOfReply: new Set(replies.flatMap((r) => r.ids.slice(-1))), thoughts }), [chat.messages, replies, thoughts]);
  const olderRuns = useMemo(() => toolRuns(older), [older]);
  const olderSteps = useMemo(() => new Map(older.flatMap((m) => m.steps ?? []).map((t) => [t.id, t] as const)), [older]);
  const shownPending = pending.filter((p) => !(p.uuid && byId.has(p.uuid)));
  const sentImages = new Map(pending.flatMap((p) => (p.uuid && p.images ? [[p.uuid, p.images] as const] : [])));
  const imagesOf = (m: { id: string; images?: readonly AttachmentRef[] }) => withSentNames(m.images, sentImages.get(m.id));
  /** What a picture mark in a reply opens: the owner's pictures sent before it. */
  const pictures = useMemo(() => pictureTrail([...older, ...chat.messages.map((m) => ({ id: m.id, role: m.role, images: imagesOf(m) }))]), [older, chat.messages, pending]);
  const words = (text: string) => <PictureText text={text}>{(t) => <MentionText text={t} onOpen={crew.onOpenFile} known={crew.known} />}</PictureText>;
  // One sign while it works: the running step, else the "Working…" line below. The face only says how a turn ended.
  const moodOf = (r: unknown) => (r === lastReply && !running && (crew.mood === "done" || crew.mood === "stopped" || crew.mood === "failed") ? crew.mood : undefined);
  const stepRuns = !!lastReply && callsOf(lastReply, chat).some((t) => t.status === "running");
  const { at: answeredAt, rest: answeredLoose } = placeAnswered(answered, chat, liveRuns.folded);
  const answeredLines = (list: readonly Approval[] | undefined) => list?.map((a) => <AnsweredLine key={a.id} text={settledText(a, sys?.deviceNames ?? {})} at={a.answeredAt} />);
  const footerAt = useMemo(() => Map.groupBy(view.footers, (f) => f.afterId), [view.footers]);
  /** The ends of the turns a reply was made in, in order. */
  const footersOf = (ids: readonly string[]) => ids.flatMap((id) => footerAt.get(id) ?? []);
  /** The call that ended a reply's work: its last one, when the reply ended as failed. Every other error is only a note. */
  const brokeOn = (r: Reply): string | undefined => {
    if (r === lastReply && (running || crew.mood === "stopped")) return undefined;
    const isError = footersOf(r.ids).at(-1)?.isError;
    const errored = !!byId.get(r.ids.at(-1)!)?.error;
    return outcomeOf({ isError }, false, errored) === "failed" ? callsOf(r, chat).at(-1)?.id : undefined;
  };
  /** The word under a message of his; `answering` is the one the running turn is for. */
  const answering = running ? chat.messages.findLast((m) => m.role === "user" && (m.own || (!isInjected(m.text) && !isHostNote(m))))?.id : undefined;
  const fateAt = new Map(fates.toReversed().map((f) => [f.uuid, f] as const));
  const fate = (id: string) => <FateLine fate={fateAt.get(id)} answering={id === answering} />;
  /** What a hand-off card is drawn from, besides its call. */
  const handoffs = [ctx.notes, ctx.manager, view.workerViews, view.workers, crew.workers, crew.groups, crew.entries, crew.spend, crew.logFor, crew.pool, crew.hidePaths, crew.onOpenFile, crew.onOpenChanges, ctx.onOpenWorker];
  /** What his own message is drawn from, besides itself. */
  const hisOf = (id: string) => [sentImages.get(id), fateAt.get(id), id === answering, crew.onOpenFile, crew.known];
  const sysParts = [sys?.approvals, sys?.deviceNames, sys?.readOnly, sys?.nameOf];
  // A turn that has not said anything yet still gets its speaker line, so the owner sees who picked it up.
  const headless = running && (!last || last.role === "user");
  const answers = <MessageHead words={speakerName(crew.speaker)} />;
  /** Who spoke last among the earlier rows: a reply of several rows gets one heading. */
  let before: string | null = null;
  return (
    <ol className="flex flex-col gap-6" aria-label="Conversation" data-select-source="chat">
      {hasTranscript && earlier.before !== null && (
        <li className="flex flex-col items-center gap-1">
          <div className="flex w-full items-center gap-3 text-xs text-muted-foreground">
            <span aria-hidden className="h-px flex-1 bg-border" />
            <button type="button" disabled={earlier.loading} onClick={onLoadEarlier} className="h-7 rounded-full border bg-background px-3 outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 max-sm:h-11">{earlier.loading ? "Loading…" : "Load earlier messages"}</button>
            <span aria-hidden className="h-px flex-1 bg-border" />
          </div>
          {earlier.error && <p role="alert" className="text-xs text-tone-danger-fg">{earlier.error}</p>}
        </li>
      )}
      {older.map((m) => {
        if (isForManager(m)) return null;
        if (m.role === "user" && isStopMark(m.text)) return <li key={`t:${m.id}`} className={ROW}><StoppedLine /></li>;
        if (m.role === "user" && !m.own && isInjected(m.text)) return keep(`t:${m.id}`, [m, notes.loose.get(m.id), view.workerViews], () => { const row = injected(m); return row && <li key={`t:${m.id}`} className={ROW}>{row}</li>; });
        if (olderRuns.folded.has(m.id)) return null;
        if (m.role === "user" && isHostNote(m)) return keep(`t:${m.id}`, [m, sysParts], () => <li key={`t:${m.id}`} className={ROW}><SystemMessage text={m.text} role="user" at={m.ts} ctx={sys} /></li>);
        const steps = [...(m.steps ?? []), ...(olderRuns.extra.get(m.id) ?? []).flatMap((id) => olderSteps.get(id) ?? [])];
        const others = m.tools.length - (m.agents?.length ?? 0);
        const starts = m.role === "user" || before !== m.role;
        before = m.role;
        const from = [m, m.id === newAt, starts, m.role === "user" ? hisOf(m.id) : [steps, pictures.at.get(m.id), speakerName(crew.speaker), crew.hidePaths], m.agents?.length ? [handoffs, m.agents.map((a) => earlierCards.get(a.id))].flat() : null];
        return keep(`t:${m.id}`, from, () => (
          <Fragment key={`t:${m.id}`}>
          {m.id === newAt && <NewLine />}
          <li id={m.role === "user" ? messageAnchor(m.id) : undefined} {...(starts && { [MESSAGE_ATTR]: "" })} className={`${ROW} scroll-mt-4`}>
            {starts && (m.role === "user" ? <MessageHead words={yourWords(m.text)} /> : answers)}
            {m.role === "user" ? <><UserBubble images={m.images} owner={m.id}><SentText text={m.text || "(prompt text not stored)"}>{words}</SentText></UserBubble>{fate(m.id)}</> : (
              <div className="flex flex-col gap-2">
                {m.text && <PictureContext.Provider value={pictures.at.get(m.id)!}><Prose text={m.text} /></PictureContext.Provider>}
                {steps.length ? <ToolGroup hidePaths={crew.hidePaths} tools={steps.map((t) => ({ ...t, status: "done" as const }))} />
                  : others > 0 && <p className="text-sm text-muted-foreground">Used {others} {others === 1 ? "tool" : "tools"}</p>}
                {m.agents?.map((a) => earlierCards.get(a.id)).filter((c) => !!c).map((c) => <DelegatedCard key={c.call.id} call={c.call} worker={c.worker} steps={view.workers.find((g) => g.parentToolUseId === c.call.id)} ctx={ctx} />)}
              </div>
            )}
          </li>
          </Fragment>
        ));
      })}
      {chat.messages.map((m) => {
        if (isForManager(m)) return null;
        if (m.role === "user" && !m.own && isInjected(m.text)) return keep(m.id, [m, notes.loose.get(m.id), view.workerViews], () => { const row = injected(m); return row && <li key={m.id} className={ROW}>{row}</li>; });
        if (liveRuns.folded.has(m.id)) return null;
        const reply = replyOf.get(m.id);
        const first = reply?.ids[0] === m.id;
        const end = reply && reply.ids.at(-1) === m.id && (m !== last || !running) ? reply : undefined;
        const calls = reply && (first || end) ? callsOf(reply, chat) : [];
        const plan = first ? planOf(calls, crew.pool) : null;
        const turnWorkers = end ? workersOf(calls, view.workerViews) : [];
        const foot = end ? totalsOf(footersOf(end.ids), end.ids) : {};
        const failedId = reply && brokeOn(reply);
        const isLast = reply !== undefined && reply === lastReply && !running;
        const card = isLast ? crew.card : null;
        const changed = end?.user ? replyEntry(crew.entries ?? [], end.user) : undefined;
        const risk = end ? riskLine(calls, answered) : null;
        const own = m.role === "user" && !isHostNote(m);
        const tools = toolsOf(allIds(m.toolIds, liveRuns.extra.get(m.id)));
        const model = end ? byId.get(end.ids.at(-1)!)?.model ?? crew.model : undefined;
        const again = end === lastReply && retryText ? retryText : undefined;
        const cutBy = m.role === "notice" ? footerAt.get(m.id)?.[0]?.cutBy : undefined;
        const blocked = m.role === "notice" && m.text.startsWith(BLOCKED_PREFIX) ? blockedReason(chat, chat.messages.indexOf(m), m.text.slice(BLOCKED_PREFIX.length)) : null;
        // Everything the row below reads that can change; each line of it only for the rows it can change.
        const from = [
          m, m.id === newAt, m.role === "user" ? hisOf(m.id) : null, own ? null : sysParts, cutBy, blocked, reply?.ids.map((id) => byId.get(id)), first, end !== undefined, end === lastReply, isLast,
          calls, tools, liveRuns.extra.get(m.id), failedId, card, moodOf(reply), foot, turnWorkers, turnWorkers.length > 0 && crew.entries, changed, end && footer, model, again && [again, onRetry, onRefill], !!onRefill,
          thoughts[m.id], pictures.at.get(m.id), answeredAt.get(m.id), plan && [...working], tools.some((t) => delegationOf(t)) && handoffs,
          risk, crew.speaker, crew.pool, crew.roster, crew.hidePaths, ctx.onOpenWorker, onAsk, turnWorkers.length > 0 && crew.checked,
        ];
        return keep(m.id, from, () => {
        const recap = end ? recapOf(turnWorkers, crew.entries ?? [], crew.pool) : [];
        const text = end ? replyText(end.ids) : "";
        const result = first && isLast && replyText(reply.ids).length >= LONG_ANSWER ? resultLine(card, moodOf(reply)) : null;
        // Deleted files are said once: by the risk line when it knows them.
        const look = end ? lookReason(calls, risk?.deletes ? undefined : changed) : null;
        const proof = end && !failedId && !look && moodOf(reply) !== "stopped" ? evidenceOf(text, calls, turnWorkers, crew.checked) : [];
        const refill = !!onRefill && mayHaveChanged(changed, calls);
        return (
          <Fragment key={m.id}>
          {m.id === newAt && <NewLine />}
          <li id={messageAnchor(m.id)} {...((own || first) && { [MESSAGE_ATTR]: "" })} data-last={(end && end === lastReply) || undefined} className={`${ROW} flex min-w-0 scroll-mt-4 flex-col gap-2`}>
            {own ? <MessageHead words={yourWords(m.text)} /> : first && answers}
            {m.role === "notice" && m.text.startsWith(BLOCKED_PREFIX) ? (
              <BlockedRow tool={m.text.slice(BLOCKED_PREFIX.length)} reason={blocked} />
            ) : m.role === "notice" && isStopMark(m.text) ? (
              <StoppedLine by={cutBy} />
            ) : m.role === "notice" || (m.role === "user" && isHostNote(m)) ? (
              <SystemMessage text={m.text} role={m.role} system={m.system} at={m.at} summary={m.summary} ctx={sys} />
            ) : m.role === "user" ? (
              <div><UserBubble images={imagesOf(m)} owner={m.id}><SentText text={m.text}>{words}</SentText></UserBubble>{fate(m.id)}</div>
            ) : (
              <>
                {first && <SpeakerLine speaker={crew.speaker} bots={botNamesOf(calls)} pool={crew.pool} mood={moodOf(reply)} />}
                {result && <ResultLine text={result} />}
                {plan && <PlanCard items={plan} speaker={crew.speaker} working={working} pool={crew.pool} />}
                {thoughts[m.id] && <ThoughtRow {...thoughts[m.id]!} />}
                {replySegments(m).map((seg, i, all) => (seg.kind === "text" ? <PictureContext.Provider key={i} value={pictures.at.get(m.id)!}><Prose text={seg.text} /></PictureContext.Provider> : (
                  <Fragment key={i}>
                    <ToolGroup hidePaths={crew.hidePaths} failedId={failedId} tools={toolsOf(allIds(seg.ids, i === all.length - 1 ? liveRuns.extra.get(m.id) : undefined)).filter((t) => !delegationOf(t))} />
                    <DelegatedCards calls={toolsOf(allIds(seg.ids, i === all.length - 1 ? liveRuns.extra.get(m.id) : undefined)).filter((t) => delegationOf(t))} workers={view.workerViews} groups={view.workers} ctx={ctx} />
                  </Fragment>
                )))}
                {m.error && <p role="alert" className="text-sm text-tone-danger-fg">{m.error}</p>}
                {answeredLines(answeredAt.get(m.id))}
                {proof.length > 0 && <EvidenceLine parts={proof} />}
                {look && <LookLine reason={look} />}
                {risk && <RiskFold text={risk.text} list={risk.list.map((c) => taskText(c, crew.hidePaths))} />}
                {(recap.length > 0 || (end && card)) && (
                  <div className="flex flex-wrap items-center gap-x-4">
                    {end && card && <WorkCard fold card={card} onAsk={onAsk} summary={summaryOf(botNamesOf(calls).length, spanOf(foot.ms, turnWorkers), foot.costUsd)} />}
                    {recap.length > 0 && <TeamRecap items={recap} onOpen={ctx.onOpenWorker} />}
                  </div>
                )}
                {/* One footer under a whole reply, not under each of its messages. */}
                {end && (
                  <ReplyFooter
                    model={model} ms={spanOf(foot.ms, turnWorkers)} costUsd={foot.costUsd}
                    tools={toolTally(calls)} copyText={text || undefined} refill={refill} onRetry={again ? () => (refill ? onRefill! : onRetry!)(again) : undefined}
                    bots={crew.roster ?? []} pool={crew.pool} onAsk={onAsk} changes={footer && end.user ? footer(end.user) : undefined}
                  />
                )}
              </>
            )}
          </li>
          </Fragment>
        );
        });
      })}
      {headless && <li><SpeakerLine speaker={crew.speaker} bots={[]} pool={crew.pool} /></li>}
      {streaming.map(([mid, s]) => (
        <li key={`s:${mid}`} className="flex flex-col gap-1.5">
          {s.text ? <PictureContext.Provider value={pictures.last}><Prose text={s.text} caret /></PictureContext.Provider> : <p className="text-sm text-muted-foreground">{s.thinking ? "Thinking…" : "Working…"}</p>}
        </li>
      ))}
      {running && streaming.length === 0 && !stepRuns && <li><p className="text-sm text-muted-foreground">Working…</p></li>}
      {chat.retry && <li><SystemRow text={retryNote(chat.retry, connection)} /></li>}
      {(after || answeredLoose.length > 0) && <li className="flex flex-col gap-2">{answeredLines(answeredLoose)}{after}</li>}
      {shownPending.map((p) => (
        <li key={p.key}>
          <UserBubble images={p.images}><PictureText text={p.text}>{(t) => <MentionText text={t} known={crew.known} />}</PictureText></UserBubble>
          {!!p.imageCount && !p.images && !p.error && <p className="mt-1 text-right text-xs text-muted-foreground">With {p.imageCount === 1 ? "1 image" : `${p.imageCount} images`}</p>}
          <p className="mt-1 text-right text-xs text-muted-foreground" role="status">
            {p.error ? (
              <span className="text-tone-danger-fg">
                {p.unconfirmed ? "Not confirmed" : "Not sent"}: {p.error}{p.imageCount && !p.unconfirmed ? ` ${unsentImages(p.imageCount)}` : ""}
                {onRetryPending && <button type="button" className={PENDING_ACT} onClick={() => onRetryPending(p.key)}>Try again</button>}
                {onEditPending && !p.unconfirmed && <button type="button" className={PENDING_ACT} onClick={() => onEditPending(p.key)}>Edit</button>}
                <button type="button" className={PENDING_ACT} onClick={() => onDismissPending(p.key)}>Dismiss</button>
              </span>
            ) : <QueuedLine message={p} running={running} name={speakerName(crew.speaker)} onTakeBack={onTakeBack && ((change) => onTakeBack(p.key, change))} onEdit={onEditPending && (() => onEditPending(p.key))} onDismiss={() => onDismissPending(p.key)} />}
          </p>
        </li>
      ))}
    </ol>
  );
}

/** What a failed send says about its images (Try again sends them, Edit puts them back in the message box). */
export const unsentImages = (n: number): string => `${n === 1 ? "1 image was" : `${n} images were`} not sent.`;

/** True when nothing was said yet and nothing is on its way (the empty-state greeting shows). */
export function isEmptyChat(view: ChatView, earlier: Earlier, hasTranscript: boolean, pendingCount: number): boolean {
  const { chat } = view;
  return !(hasTranscript && earlier.before !== null) && olderThanLive(earlier.items, chat).length === 0 && chat.messages.length === 0
    && Object.keys(chat.streaming).length === 0 && pendingCount === 0 && chat.turn !== "running";
}
