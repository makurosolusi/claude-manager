import { Fragment, useCallback, useMemo, useRef, type ReactNode } from "react";
import { PendingBubbles } from "@/components/workspace.chat.pending.tsx";
import { ActMark } from "@/components/act.mark.tsx";
import { composerText } from "@/components/workspace.composer.tsx";
import { FootReplyButton, ReplyButton, ReplyPartButton, sentAt, type Source } from "@/components/workspace.reply.to.tsx";
import { canReplyTo, gist, takeReply } from "@/lib/chat.reply.ts";
import { useKeptRows } from "@/lib/draw.kept.ts";
import { retryNote } from "@/lib/claude.retry.ts";
import { words } from "../../lang/lang.ts";
import { useLang } from "@/lib/lang.use.ts";
import type { AttachmentRef } from "../../attachments/attachments.types.ts";
import type { Card } from "../../board/board.types.ts";
import type { MessageFate } from "../../board/journey.types.ts";
import type { RequestCard } from "../../board/request.card.types.ts";
import { AddedTo, RequestCardView } from "@/components/request.card.tsx";
import { CardDetails } from "@/components/workspace.journey.incard.tsx";
import { requestCostText } from "@/lib/message.fate.ts";
import { rowName } from "@/lib/workspace.journey.ts";
import { NewLine } from "@/components/workspace.answer.scroll.tsx";
import { hasHisLine, HIS_ROW, HisLine } from "@/components/workspace.fate.tsx";
import { answerLine, answersTo, sentLine } from "@/components/workspace.answers.line.tsx";
import type { RowLink } from "../../host/turn.links.ts";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { parsePeer } from "../../managers/peer.message.ts";
import type { Approval } from "../../host/approvals.ts";
import { StoppedLine, type ReplyPart } from "@/components/answer.parts.tsx";
import { AnswerBody } from "@/components/workspace.answer.tsx";
import type { CheckedReport } from "../../server/checked.api.ts";
import { evidenceOf } from "@/lib/answer.evidence.ts";
import { riskLine } from "@/lib/answer.risk.ts";
import { answerParts, earlierParts } from "@/lib/answer.shape.ts";
import { asks, callsKey, callTopics, onlyTopic, repliedTopic, tasksSaid, topicsOf } from "@/lib/answer.topic.ts";
import type { Topic } from "../../board/board.types.ts";
import { voicesOf } from "@/lib/answer.voice.ts";
import { newestReports } from "@/lib/request.state.ts";
import { AnsweredLine, BlockedRow, messageAnchor, settledText } from "@/components/approval.parts.tsx";
import { isStopMark, LONG_ANSWER, lookReason, mayHaveChanged, placeAnswered, resultLine } from "@/lib/answer.facts.ts";
import { replyEntry } from "@/lib/workspace.changes.ts";
import { PeerLines } from "@/components/chat.peer.tsx";
import { SystemMessage, type SysCtx } from "@/components/chat.system.tsx";
import { SystemRow } from "@/components/manager.chat.list.tsx";
import type { Earlier, PendingSend } from "@/components/manager.session.actions.tsx";
import { isHostNote, olderThanLive, placeRows, type ChatView } from "@/components/manager.session.model.tsx";
import { isInjected, noteLine, noteWho, notesByCard } from "@/lib/workspace.notify.ts";
import type { CardContext } from "@/components/workspace.delegation.tsx";
import { MentionText } from "@/components/workspace.mention.chips.tsx";
import { ReadingMark } from "@/components/reading.mark.tsx";
import { Prose, UserBubble, useThoughts, withSentNames } from "@/components/workspace.message.tsx";
import { PictureContext, PictureText } from "@/components/chat.picture.mark.tsx";
import { SentText } from "@/components/pointing.chip.tsx";
import { pictureTrail } from "@/lib/picture.trail.ts";
import { SpeakerLine } from "@/components/workspace.speaker.tsx";
import { NowRow } from "@/components/act.helpers.tsx";
import { nowOf } from "@/lib/act.ts";
import { MESSAGE_ATTR } from "@/lib/chat.keys.ts";
import { toolRuns } from "@/lib/chat.runs.ts";
import { QuietNote } from "@/components/chat.quiet.note.tsx";
import { quietRuns } from "@/lib/chat.system.ts";
import { BLOCKED_PREFIX, blockedReason, messagesById, type ChatState } from "@/lib/managers.model.ts";
import { CLAUDE_SPEAKER, speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import { planOf } from "@/lib/workspace.plan.ts";
import { delegationOf, earlierCalls, taskText, workingNow } from "@/lib/workspace.team.ts";
import { botNamesOf, callsOf, outcomeOf, recapOf, repliesOf, spanOf, summaryOf, toolTally, totalsOf, workersOf, type Mood, type Reply } from "@/lib/workspace.turn.ts";

/** The last rows are always laid out: one that takes the place of a sent message or streamed text would start at the hint's height, and
 *  the end of the chat would jump there and back. `contain` keeps them drawn like the others. */
// A row with a spotlighted card lets its ring show outside the card; one being read lets its edge and its strip do so.
const ROW_END = "[contain:content] [&:nth-last-child(-n+12)]:[content-visibility:visible] has-[[data-flash]]:[contain:none] has-[[data-flash]]:[content-visibility:visible] has-[[data-reading]]:relative has-[[data-reading]]:[contain:none] has-[[data-reading]]:[content-visibility:visible]";
// On a phone or by finger a row also takes in the column's padding: an answer's 44 px buttons reach left of its text.
const ROW_SIDES = "max-sm:-mx-3.5 max-sm:px-3.5 [@media(hover:none)]:-mx-3.5 [@media(hover:none)]:px-3.5";
/** Rows far off screen skip layout and paint; the size hint keeps the scrollbar steady. */
// A row clips what hangs outside it (content-visibility), so one with a Reply button takes in the gap below, where the button stands.
const ROW = `group/reply [content-visibility:auto] [contain-intrinsic-size:auto_120px] ${ROW_END} ${ROW_SIDES} [@media(hover:hover)]:has-[[data-reply-button]]:-mb-6 [@media(hover:hover)]:has-[[data-reply-button]]:pb-6`;

/** Enough of his message to know it by in a screen reader's list of headings. */
const HEAD_CHARS = 60;
const SAY = words(
  {
    you: "You", youSaid: (text: string) => `You: ${text}`, conversation: "Conversation", loading: "Loading…", earlier: "Load earlier messages", noPrompt: "(prompt text not stored)",
  },
  {
    you: "Anda", youSaid: (text) => `Anda: ${text}`, conversation: "Percakapan", loading: "Memuat…", earlier: "Muat pesan lebih lama", noPrompt: "(teks prompt tidak disimpan)",
  },
);
const yourWords = (text: string): string => { const t = gist(text); return t ? SAY().youSaid(t.length > HEAD_CHARS ? `${t.slice(0, HEAD_CHARS)}…` : t) : SAY().you; };
/** The heading of a message, for a screen reader only: it jumps from one to the next. Left out of what he selects and copies. */
const MessageHead = ({ words }: { words: string }) => <h2 className="sr-only select-none">{words}</h2>;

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
  /** Retry keeps its place but cannot be pressed for now. */
  retryOff?: boolean;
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
  /** The live cards of his requests (the board's); each stands under the message that started it. */
  cards?: readonly RequestCard[];
  /** When the cards were last read, while they may be out of date. */
  unreadSince?: number;
  /** A card's link to where the request can be answered. */
  onGo?: (card: RequestCard) => void;
  /** Brings up the message a card stands under. */
  onShowCard?: (uuid: string) => void;
  /** The message "New" stands before; none when all is read. */
  newAt?: string | null;
  /** The owner's requests (the board's), to say which one each note is about. */
  topics?: readonly Topic[];
  /** The one request he chose to see; his own messages, questions, approvals and errors stay. */
  only?: number;
  /** Restart rows of the manager's record and ended voice orders (`node`, drawn as it is), each at its own time. A row with
   *  `after` stands behind that message of his, sent or still on its way; `move` is the name it glides and fades in by. */
  restarts?: readonly { key: string; at: string; text?: string; node?: ReactNode; after?: string; move?: string }[];
  /** The chat he can reply in: each message then has a Reply button. */
  chatId?: string;
}

/** One empty list for every render, so what is read from it is kept. */
const NO_FATES: readonly MessageFate[] = [];

/** The conversation: owner bubbles on the right (mentions as file chips); each reply opens with who answered and who it went to,
 *  the plan, then text, tool steps and hand-off cards in stream order, and ends with the team recap and a footer. */
export function ChatThread({ view, earlier, onLoadEarlier, hasTranscript, pending, onDismissPending, onRetryPending, onEditPending, onTakeBack, after, running, footer, onRetry, retryOff, onRefill, answered = [], crew = { speaker: CLAUDE_SPEAKER }, connection, sys, fates = NO_FATES, cards = [], unreadSince, onGo, onShowCard, newAt, topics, only, restarts = [], chatId }: Props) {
  const { chat } = view;
  const thoughts = useThoughts(chat.streaming);
  // While an answer streams only `chat.streaming` changes: what is read from the messages is kept, and so are the rows drawn from it.
  // A kept row holds its words, so the language is one of the things it is drawn from.
  const lang = useLang();
  const t = SAY(lang);
  const kept = useKeptRows();
  const keep = (key: string, from: unknown[], draw: () => ReactNode) => kept(key, [lang, ...from], draw);
  const byId = messagesById(chat.messages);
  const older = useMemo(() => olderThanLive(earlier.items, chat), [earlier.items, chat.messages]);
  const quiet = quietRuns([...older, ...chat.messages]);
  const quietRow = (key: string, id: string) => !quiet.skip.has(id) && row(key, id, false, <QuietNote notes={quiet.at.get(id)!} />);
  // Every earlier item, not only the rows shown: the memo then changes only with the page of history or the worker list.
  const earlierCards = useMemo(() => earlierCalls(earlier.items, view.workerViews), [earlier.items, view.workerViews]);
  // Worker notifications attach to their card; one no card claims shows as a single event line, never an owner bubble.
  const notes = useMemo(() => notesByCard([...earlier.items, ...chat.messages].filter((m) => m.role === "user"), view.workerViews), [earlier.items, chat.messages, view.workerViews]);
  // The page hands these over anew on every render. The rows keep the first one they were drawn with, so it asks for the newest.
  const now = useRef(crew);
  now.current = crew;
  const askLatest = useCallback((text: string) => now.current.onAsk?.(text), []);
  const openLatest = useCallback((task: string) => now.current.onOpenWorker?.(task), []);
  const links = useRef({ onGo, onShowCard });
  links.current = { onGo, onShowCard };
  const goLatest = useCallback((card: RequestCard) => links.current.onGo?.(card), []);
  const showLatest = useCallback((uuid: string) => links.current.onShowCard?.(uuid), []);
  const onAsk = crew.onAsk && askLatest;
  const ctx = { ...crew, onAsk, onOpenWorker: crew.onOpenWorker && openLatest, notes: notes.byCard, manager: speakerName(crew.speaker) };
  /** A machine-written user turn: a peer's collapsed line, its loose event line, or nothing. */
  const injected = (m: { id: string; text: string }) => { const n = notes.loose.get(m.id); return n ? <SystemRow text={noteLine(n, noteWho(n))} /> : parsePeer(m.text) && <PeerLines text={m.text} workers={view.workerViews} />; };
  const streaming = Object.entries(chat.streaming);
  const replies = useMemo(() => repliesOf(chat.messages), [chat.messages]);
  const replyOf = useMemo(() => new Map(replies.flatMap((r) => r.ids.map((id) => [id, r] as const))), [replies]);
  const last = chat.messages.at(-1);
  const lastReply = replies.at(-1);
  const helpers = workingNow(view.workerViews);
  const working = new Set(helpers.map((w) => w.type));
  /** The reply the running turn is still writing; none while his new message has no answer yet. */
  const openReply = running && !(last?.role === "user" && !isHostNote(last)) ? lastReply : undefined;
  const newestStep = openReply && callsOf(openReply, chat).findLast((c) => !delegationOf(c))?.id;
  const userText = (id: string | null) => (id === null ? undefined : byId.get(id)?.text);
  const asked = onRetry && !running && streaming.length === 0 && last?.role === "assistant" ? userText(lastReply?.user ?? null) : undefined;
  const retryText = asked && !isInjected(asked) ? asked : undefined; // never send a machine's words again as the owner's
  /** All of a reply's text, for Copy. */
  const replyText = (ids: string[]) => ids.map((id) => byId.get(id)?.text ?? "").filter(Boolean).join("\n\n");
  const readParts = (ids: string[]) => ids.map((id) => ({ id, text: byId.get(id)?.text ?? "" })).filter((p) => p.text.trim());
  const toolsOf = (ids: string[]) => ids.flatMap((t) => (chat.tools[t] ? [chat.tools[t]!] : []));
  // Tool-only messages fold into the call group before them, so five calls read as one block, not five rows with gaps.
  // The open reply has no last message yet: its newest call folds at once, instead of standing alone until the next one.
  const liveRuns = useMemo(() => toolRuns(chat.messages, { lastOfReply: new Set(replies.flatMap((r) => (r === openReply ? [] : r.ids.slice(-1)))), thoughts }), [chat.messages, replies, openReply, thoughts]);
  const olderRuns = useMemo(() => toolRuns(older), [older]);
  const voices = useMemo(() => voicesOf([...older, ...chat.messages], view.footers, running), [older, chat.messages, view.footers, running]);
  const about = useMemo(() => topicsOf([...older, ...chat.messages], topics, { tools: chat.tools, voices, fates, running }), [older, chat.messages, chat.tools, topics, voices, fates, running]);
  const callsAbout = useMemo(() => callTopics(about), [about]);
  /** What the calls of a row are about, its folded messages' too, as one thing to compare. */
  const callsIn = (m: { toolIds?: readonly string[]; steps?: readonly { id: string }[]; agents?: readonly { id: string }[] }, extra: readonly string[] = []) =>
    callsKey(callsAbout, [...(m.toolIds ?? []), ...[...(m.steps ?? []), ...(m.agents ?? [])].map((c) => c.id), ...extra]);
  const newest = useMemo(() => newestReports(about, voices), [about, voices]);
  /** The task each reply of his is about, by message. */
  const repliedAbout = useMemo(() => new Map([...older, ...chat.messages].map((m) => [m.id, m.role === "user" ? repliedTopic(topics, m.text) : undefined])), [older, chat.messages, topics]);
  /** Whether a reply's row has nothing for the chosen task and nothing that must stay. */
  const offTask = (ids: readonly string[], text: string) => only !== undefined && !asks(text) && !ids.some((id) => about.get(id)?.ids.has(only));
  const restartsAt = placeRows(restarts, [...older, ...chat.messages]);
  // `data-mine` keeps a named row out of what counts as an answer (lib/subtitle.scroll.ts).
  const restartRow = (r: (typeof restarts)[number]) => <li key={r.key} data-move={r.move} data-mine={r.move ? true : undefined} className="min-w-0">{r.node ?? <SystemRow text={r.text!} />}</li>;
  const restartRows = (id: string | null) => restartsAt.get(id)?.map(restartRow);
  /** The earlier steps; the transcript marks only the failed ones, so the rest read as done. */
  const olderSteps = useMemo(() => new Map(older.flatMap((m) => m.steps ?? []).map((t) => [t.id, { call: { ...t, status: t.status ?? ("done" as const) } }] as const)), [older]);
  /** One message may be several entries of the transcript: the last one with words carries its mark while it is read aloud. */
  const readAt = useMemo(() => new Map(older.flatMap((m) => (m.role === "assistant" && m.text ? [[m.mid ?? m.id, m.id] as const] : []))), [older]);
  /** The earlier messages a reply starts in. */
  const olderReplies = useMemo(() => repliesOf(older), [older]);
  const olderStarts = useMemo(() => new Set(olderReplies.flatMap((r) => r.ids.slice(0, 1))), [olderReplies]);
  /** When the transcript says each message came out, by its entry and by its message id (a live answer has that one): for a live one the host sent without a time. */
  const savedAt = useMemo(() => new Map(earlier.items.flatMap((m) => [m.id, ...(m.mid ? [m.mid] : [])].map((id) => [id, m.ts] as const))), [earlier.items]);
  const timeOf = (m: Source) => sentAt(m) ?? savedAt.get(m.id) ?? null;
  const olderById = useMemo(() => new Map(older.map((m) => [m.id, m] as const)), [older]);
  const shownPending = pending.filter((p) => !(p.uuid && (byId.has(p.uuid) || older.some((m) => m.id === p.uuid))));
  const sentImages = new Map(pending.flatMap((p) => (p.uuid && p.images ? [[p.uuid, p.images] as const] : [])));
  const imagesOf = (m: { id: string; images?: readonly AttachmentRef[] }) => withSentNames(m.images, sentImages.get(m.id));
  /** A sent message keeps the name its pending row had, so it is known as the same row (`data-move`). */
  const sentKeys = new Map(pending.flatMap((p) => (p.uuid ? [[p.uuid, p.key] as const] : [])));
  /** What a picture mark in a reply opens: the owner's pictures sent before it. */
  const pictures = useMemo(() => pictureTrail([...older, ...chat.messages].map((m) => ({ id: m.id, role: m.role, images: imagesOf(m) }))), [older, chat.messages, pending]);
  const words = (text: string) => <PictureText text={text}>{(t) => <MentionText text={t} onOpen={crew.onOpenFile} known={crew.known} />}</PictureText>;
  // One sign while it works: the now line at the end of the reply. The face only says how a turn ended.
  const moodOf = (r: unknown) => (r === lastReply && !running && (crew.mood === "done" || crew.mood === "stopped" || crew.mood === "failed") ? crew.mood : undefined);
  const writing = streaming.some(([, s]) => s.text);
  // One place at the end for what is going on now: it stays while anything works and only its content changes.
  const busy = running || helpers.length > 0;
  const tidying = chat.messages.some((m) => m.system === "compacting");
  const doing = busy ? nowOf({ writing, approvals: sys?.approvals, calls: running && lastReply ? callsOf(lastReply, chat) : [], workers: view.workerViews, pool: crew.pool, groups: view.workers, hidePaths: crew.hidePaths, tidying }) : null;
  const { at: answeredAt, rest: answeredLoose } = placeAnswered(answered, chat, liveRuns.folded);
  const answeredWords = (list: readonly Approval[] | undefined) => list?.map((a) => ({ id: a.id, text: settledText(a, sys?.deviceNames ?? {}), at: a.answeredAt }));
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
  /** A message that stays however the chat is filtered: it failed, or holds a question to him. */
  const stays = (m: { id: string; error?: string }, r: Reply | undefined, ids: readonly string[]) =>
    !!m.error || !!(r && brokeOn(r)) || answeredAt.has(m.id) || ids.some((id) => byId.get(id)?.toolIds.some((t) => chat.tools[t]?.name === "AskUserQuestion"));
  const folded = (id: string, runs: ReadonlySet<string>) => runs.has(id) || quiet.at.has(id) || quiet.skip.has(id);
  const shownOlder = (id: string) => !folded(id, olderRuns.folded) && !offTask([id, ...(olderRuns.extra.get(id) ?? [])], olderById.get(id)?.text ?? "");
  const shownLive = (id: string) => {
    const m = byId.get(id)!;
    const mine = [id, ...(liveRuns.extra.get(id) ?? [])];
    return !folded(id, liveRuns.folded) && (stays(m, replyOf.get(id), mine) || !offTask(mine, m.text));
  };
  /** Where one reply says a time, among its messages shown: once on the first, the newest words'. A report card says its own, so with
   *  one only the plain words that follow it say theirs: they came later. */
  const stampsOf = (ids: readonly string[]): [string, string][] => {
    const said = ids.flatMap((id) => { const m = byId.get(id) ?? olderById.get(id); return m ? [{ id, text: m.text, at: timeOf(m) }] : []; });
    if (!ids.some((id) => voices.get(id)?.includes("report"))) {
      const newest = said.findLast((m) => m.text && m.at)?.at;
      return newest ? [[ids[0]!, newest]] : [];
    }
    let afterReport = false;
    return said.flatMap(({ id, at }): [string, string][] => {
      const voice = voices.get(id);
      if (voice?.includes("report")) afterReport = true;
      else if (afterReport && voice?.includes("plain")) {
        afterReport = false;
        return at ? [[id, at]] : [];
      }
      return [];
    });
  };
  const stampAt = new Map([
    ...olderReplies.flatMap((r) => stampsOf(r.ids.filter(shownOlder))),
    ...replies.flatMap((r) => stampsOf(r.ids.filter(shownLive))),
  ]);
  /** The word under a message of his; `answering` is the one the running turn is for. */
  const answering = running ? chat.messages.findLast((m) => m.role === "user" && (m.own || (!isInjected(m.text) && !isHostNote(m))))?.id : undefined;
  const fateAt = new Map(fates.toReversed().map((f) => [f.uuid, f] as const));
  const cardAt = new Map(cards.map((c) => [c.anchor, c] as const));
  const cardOf = new Map(cards.map((c) => [c.row.id, c] as const));
  const costOf = (task: number | null) => { const cost = fates.find((f) => f.task === task && f.cost)?.cost; return cost && requestCostText(cost); };
  /** The card a later message of his belongs to. */
  const addedTo = (id: string) => { const task = fateAt.get(id)?.task; return !cardAt.has(id) && task !== undefined ? cardOf.get(task) : undefined; };
  /** A request's card, or which card a later message was added to; a message with neither says its state in its own line. */
  const cardUnder = (id: string) => {
    const card = cardAt.get(id);
    if (card) return <RequestCardView card={card} unreadSince={unreadSince} cost={costOf(card.row.id)} hidePaths={crew.hidePaths} now={Date.now()} onGo={onGo && (() => goLatest(card))} details={card.row.id !== null && <CardDetails request={card.row.id} name={card.row.label ?? undefined} hidePaths={crew.hidePaths} />} />;
    const on = addedTo(id);
    return on ? <AddedTo name={taskText(rowName(on.row.title, on.row.label ?? undefined), crew.hidePaths)} onShow={() => showLatest(on.anchor)} /> : null;
  };
  /** What a hand-off card is drawn from, besides its call. */
  const handoffs = [ctx.notes, ctx.manager, view.workerViews, view.workers, crew.workers, crew.groups, crew.entries, crew.spend, crew.logFor, crew.pool, crew.hidePaths, crew.onOpenFile, crew.onOpenChanges, ctx.onOpenWorker];
  /** What his own message is drawn from, besides itself. */
  const hisOf = (id: string) => {
    const card = cardAt.get(id);
    const on = addedTo(id);
    return [sentImages.get(id), sentKeys.get(id), fateAt.get(id), id === answering, repliedAbout.get(id)?.name, repliedAbout.get(id)?.hue, crew.onOpenFile, crew.known,
      card, card && [unreadSince, costOf(card.row.id), !!onGo], on && [on.anchor, on.row.title, on.row.label], (card || on) && crew.hidePaths];
  };
  const sysParts = [sys?.approvals, sys?.deviceNames, sys?.readOnly, sys?.nameOf, view.workerViews, topics, crew.hidePaths, ctx.onOpenWorker, crew.speaker];
  const self = crew.speaker?.manager ? { name: speakerName(crew.speaker), animal: crew.speaker.animal } : undefined;
  const sysCtx: SysCtx = { ...sys, workers: view.workerViews, topics, hidePaths: crew.hidePaths, onOpenWorker: ctx.onOpenWorker, self };
  // A turn that has not said anything yet still gets its speaker line, so the owner sees who picked it up. In a new chat it
  // waits for his message to be confirmed: it belongs under it.
  const headless = running && !tidying && (last ? last.role === "user" : shownPending.length === 0);
  const speakerHead = <SpeakerLine speaker={crew.speaker} bots={[]} pool={crew.pool} />;
  /** An answer about one task carries it, unless its report's block does; one about more has a button on each part instead (`replyPart`). */
  const oneTask = (m: Source) => { const tasks = tasksSaid(about.get(m.id)); return tasks.length === 1 ? tasks[0] : undefined; };
  const inBlock = (m: Source) => !!oneTask(m) && !!about.get(m.id)?.texts.some((parts, k) => voices.get(m.id)?.[k] === "report" && parts.some((p) => p.topic));
  /** Every part of it has a button of its own, so one more for the whole would stand there twice. */
  const inParts = (m: Source) => tasksSaid(about.get(m.id)).length > 1 && about.get(m.id)!.texts.flat().every((p) => p.topic);
  /** `inFoot`: the buttons stand in the footer (`footReply`), so only the line is left to draw. */
  const replyTo = (m: Source, mine: boolean, line?: ReactNode, inFoot?: boolean) =>
    chatId ? <ReplyButton chat={chatId} message={m} mine={mine} line={line} topic={oneTask(m)} elsewhere={inFoot || (!mine && (inBlock(m) || inParts(m)))} /> : line;
  const footReply = (m: Source) => (chatId && m.text && !inBlock(m) ? <FootReplyButton chat={chatId} message={m} topic={oneTask(m)} /> : undefined);
  const replyButton = (m: Source, worded: boolean): ReplyPart | undefined => (chatId ? (topic, text) => <ReplyPartButton chat={chatId} message={m} topic={topic} text={text} worded={worded} /> : undefined);
  const replyPart = (m: Source) => (tasksSaid(about.get(m.id)).length > 1 ? replyButton(m, false) : undefined);
  /** His message's words, live or loaded from before. */
  const hisText = (uuid: string) => byId.get(uuid)?.text ?? older.find((m) => m.id === uuid)?.text;
  const linesTo = (to: ReturnType<typeof answersTo>) => answerLine(to, hisText);
  /** Which messages of his an answer says it is for, under it: not one its topic line names already. */
  const answersOf = (m: Parameters<typeof answersTo>[0] & { id: string }) => {
    const named = about.get(m.id)?.texts.flat().flatMap((p) => (p.kind === "message" ? [p.uuid] : [])) ?? [];
    return answersTo(m, fates).filter((x) => !named.includes(x.uuid));
  };
  /** What a row says of its message, for a jump to it and for replying to a selection in it. */
  const marks = (m: Source, mine: boolean) => {
    const ref = m.mid ?? m.id;
    return { "data-mid": m.mid, ...(chatId && m.text && canReplyTo(ref) && { "data-reply": ref, "data-mine": mine || undefined, "data-at": sentAt(m) ?? undefined }) };
  };
  /** The row of message `id`; `head`: it starts a message, which has a heading. `last`: the end of the last reply. */
  const row = (key: string, id: string, head: string | false, body: ReactNode, last?: boolean, attrs?: ReturnType<typeof marks>) => (
    <Fragment key={key}>
      {id === newAt && <NewLine />}
      <li id={messageAnchor(id)} data-move={sentKeys.get(id) ?? id} {...attrs}{...(head && { [MESSAGE_ATTR]: "" })} data-last={last || undefined} className={`${ROW} flex min-w-0 scroll-mt-4 flex-col gap-2`}>
        {head && <MessageHead words={head} />}
        {body}
      </li>
    </Fragment>
  );
  /** What he wrote, then one line with what became of it, then its request's card. */
  const his = (m: Source & { images?: readonly AttachmentRef[]; link?: RowLink }, text: string) => {
    const card = cardUnder(m.id);
    const state = card ? undefined : fateAt.get(m.id);
    const at = timeOf(m);
    const mark = sentLine(m.link);
    const line = hasHisLine(at, state, mark) ? <HisLine at={at} fate={state} answering={m.id === answering} mark={mark} /> : undefined;
    const reply = replyTo(m, true, line);
    return (
      <>
        <div>
          <UserBubble images={imagesOf(m)} owner={m.id}><SentText text={text} topic={repliedAbout.get(m.id)}>{words}</SentText></UserBubble>
          {line && <div className={HIS_ROW}>{reply}</div>}
          {card}
        </div>
        {!line && reply}
      </>
    );
  };
  return (
    <ol className="flex flex-col gap-6" aria-label={t.conversation} data-select-source="chat">
      {hasTranscript && earlier.before !== null && (
        <li className="flex flex-col items-center gap-1">
          <div className="flex w-full items-center gap-3 text-xs text-muted-foreground">
            <span aria-hidden className="h-px flex-1 bg-border" />
            <button type="button" disabled={earlier.loading} onClick={onLoadEarlier} className="inline-flex h-7 items-center gap-1.5 rounded-full border bg-background px-3 outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 max-sm:h-11">{earlier.loading && <ActMark act="look" className="text-current" />}{earlier.loading ? t.loading : t.earlier}</button>
            <span aria-hidden className="h-px flex-1 bg-border" />
          </div>
          {earlier.error && <p role="alert" className="text-xs text-tone-danger-fg">{earlier.error}</p>}
        </li>
      )}
      {older.map((m) => {
        const key = `t:${m.id}`;
        if (quiet.at.has(m.id) || quiet.skip.has(m.id)) return quietRow(key, m.id);
        if (m.role === "user" && isStopMark(m.text)) return <li key={key} className={ROW}><StoppedLine /></li>;
        if (m.role === "user" && !m.own && isInjected(m.text)) return keep(key, [m, notes.loose.get(m.id), view.workerViews], () => { const row = injected(m); return row && <li key={key} className={ROW}>{row}</li>; });
        if (olderRuns.folded.has(m.id)) return null;
        if (m.role === "notice") return keep(key, [m, sysParts], () => <li key={key} className={ROW}><SystemMessage text={m.text} role="notice" system={m.system} at={m.ts} summary={m.summary} ctx={sysCtx} /></li>);
        if (m.role === "user" && isHostNote(m)) return keep(key, [m, sysParts], () => <li key={key} className={ROW}><SystemMessage text={m.text} role="user" at={m.ts} ctx={sysCtx} /></li>);
        if (m.role === "user") return keep(key, [m, m.id === newAt, hisOf(m.id)], () => row(key, m.id, yourWords(m.text), his(m, m.text || t.noPrompt), false, marks(m, true)));
        const extra = olderRuns.extra.get(m.id);
        const starts = olderStarts.has(m.id);
        const stamp = stampAt.get(m.id);
        if (offTask([m.id, ...(extra ?? [])], m.text)) return null;
        const to = answersOf(m);
        const readId = readAt.get(m.mid ?? m.id) === m.id ? m.mid ?? m.id : undefined;
        const from = [m, readId, to.map((x) => `${x.uuid} ${hisText(x.uuid)}`).join(), voices.get(m.id), about.get(m.id)?.key, callsIn(m, extra), only, m.id === newAt, starts, stamp, extra?.map((id) => olderSteps.get(id)), pictures.at.get(m.id), speakerName(crew.speaker), crew.hidePaths, newest.get(m.id), m.agents?.length ? [handoffs, m.agents.map((a) => earlierCards.get(a.id))].flat() : null];
        return keep(key, from, () => row(key, m.id, starts && speakerName(crew.speaker), <>{readId && <ReadingMark id={readId} />}<AnswerBody answer={{ newest: newest.get(m.id), parts: earlierParts(m, extra, (id) => olderSteps.get(id) ?? earlierCards.get(id)), voices: voices.get(m.id), topics: about.get(m.id)?.texts, about: callsAbout, only, replyPart: replyPart(m), replyHead: replyButton(m, true), pictures: pictures.at.get(m.id)!, at: timeOf(m), stamp }} crew={ctx} groups={view.workers} />{m.text && replyTo(m, false, linesTo(to))}</>, false, marks(m, false)));
      }).map((node, i) => <Fragment key={`t:${older[i]!.id}`}>{restartRows(older[i]!.id)}{node}</Fragment>)}
      {chat.messages.map((m) => {
        if (quiet.at.has(m.id) || quiet.skip.has(m.id)) return quietRow(m.id, m.id);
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
        const mine = [m.id, ...(liveRuns.extra.get(m.id) ?? [])];
        if (m.role === "assistant" && !stays(m, reply, mine) && offTask(mine, m.text)) return null;
        // Nothing to show (yet): no empty row with a gap of its own.
        if (m.role === "assistant" && !first && !end && !m.text.trim() && !m.toolIds.length && !m.error && !thoughts[m.id] && !answeredAt.has(m.id) && m.id !== newAt) return null;
        const isLast = reply !== undefined && reply === lastReply && !running;
        const closing = isLast ? crew.card : null;
        // The request's own card already says it, unless something is unchecked or waits on him.
        const request = reply?.user ? cardAt.get(reply.user) : undefined;
        const card = request && !request.row.unverified && !closing?.debt.length ? null : closing;
        const changed = end?.user ? replyEntry(crew.entries ?? [], end.user) : undefined;
        const risk = end ? riskLine(calls, answered) : null;
        const own = m.role === "user" && !isHostNote(m);
        const tools = toolsOf([...m.toolIds, ...(liveRuns.extra.get(m.id) ?? [])]);
        const live = tools.some((c) => c.id === newestStep) ? newestStep : undefined;
        const model = end ? byId.get(end.ids.at(-1)!)?.model ?? crew.model : undefined;
        const again = end === lastReply && retryText ? retryText : undefined;
        const cutBy = m.role === "notice" ? footerAt.get(m.id)?.[0]?.cutBy : undefined;
        const blocked = m.role === "notice" && m.text.startsWith(BLOCKED_PREFIX) ? blockedReason(chat, chat.messages.indexOf(m), m.text.slice(BLOCKED_PREFIX.length)) : null;
        const at = timeOf(m);
        const stamp = stampAt.get(m.id);
        // Everything the row below reads that can change; each line of it only for the rows it can change.
        const to = m.role === "assistant" ? answersOf(m) : [];
        const from = [
          m, at, stamp, newest.get(m.id), to.map((x) => `${x.uuid} ${hisText(x.uuid)}`).join(), voices.get(m.id), about.get(m.id)?.key, callsIn(m, liveRuns.extra.get(m.id)), only, m.id === newAt, m.role === "user" ? hisOf(m.id) : null, own ? null : sysParts, cutBy, blocked, reply?.ids.map((id) => byId.get(id)), first, end !== undefined, end === lastReply, isLast,
          calls, tools, liveRuns.extra.get(m.id), live, failedId, card, closing, moodOf(reply), foot, turnWorkers, turnWorkers.length > 0 && crew.entries, callsKey(callsAbout, turnWorkers.flatMap((w) => w.toolUseId ?? [])), changed, end && footer, model, again && [again, onRetry, onRefill, retryOff], !!onRefill,
          thoughts[m.id], pictures.at.get(m.id), answeredAt.get(m.id), plan && [...working], tools.some((t) => delegationOf(t)) && handoffs,
          risk, crew.speaker, crew.pool, crew.roster, crew.hidePaths, ctx.onOpenWorker, onAsk, turnWorkers.length > 0 && crew.checked,
        ];
        return keep(m.id, from, () => {
        const recap = end ? recapOf(turnWorkers, crew.entries ?? [], crew.pool, (call) => onlyTopic(callsAbout, call)) : [];
        const text = end ? replyText(end.ids) : "";
        const result = first && isLast && replyText(reply.ids).length >= LONG_ANSWER ? resultLine(closing, moodOf(reply)) : null;
        // Deleted files are said once: by the risk line when it knows them.
        const look = end ? lookReason(calls, risk?.deletes ? undefined : changed) : null;
        const proof = end && !failedId && !look && moodOf(reply) !== "stopped" ? evidenceOf(text, calls, turnWorkers, crew.checked) : [];
        const refill = !!onRefill && mayHaveChanged(changed, calls);
        const bots = botNamesOf(calls);
        const ms = spanOf(foot.ms, turnWorkers);
        return row(m.id, m.id, own ? yourWords(m.text) : first && speakerName(crew.speaker), (
            m.role === "notice" && m.text.startsWith(BLOCKED_PREFIX) ? (
              <BlockedRow tool={m.text.slice(BLOCKED_PREFIX.length)} reason={blocked} />
            ) : m.role === "notice" && isStopMark(m.text) ? (
              <StoppedLine by={cutBy} />
            ) : m.role === "notice" || (m.role === "user" && isHostNote(m)) ? (
              <SystemMessage text={m.text} role={m.role} system={m.system} at={m.at} summary={m.summary} ctx={sysCtx} />
            ) : m.role === "user" ? his(m, m.text) : (<>
              {m.text && <ReadingMark id={m.id} />}
              <AnswerBody crew={ctx} groups={view.workers} answer={{
                newest: newest.get(m.id),
                parts: answerParts(m, liveRuns.extra.get(m.id), (id) => { const call = chat.tools[id]; return call && { call, worker: view.workerViews?.find((w) => w.toolUseId === id) }; }),
                voices: voices.get(m.id), topics: about.get(m.id)?.texts, about: callsAbout, only, replyPart: replyPart(m), replyHead: replyButton(m, true), pictures: pictures.at.get(m.id)!, thought: thoughts[m.id], failedId, live, error: m.error, answered: answeredWords(answeredAt.get(m.id)), at, stamp,
                opens: first ? { bots, mood: moodOf(reply), plan, working, result } : undefined,
                ends: end && {
                  proof, look, risk, recap, card, summary: summaryOf(bots.length, ms, foot.costUsd),
                  foot: { model, ms, costUsd: foot.costUsd, tools: toolTally(calls), copyText: text || undefined, read: chatId && text.trim() ? { managerId: chatId, parts: readParts(end.ids) } : undefined, refill, onRetry: again ? () => (refill ? onRefill!(chatId ? takeReply(chatId, again, composerText()) : again) : onRetry!(again)) : undefined, retryOff, changes: footer && end.user ? footer(end.user) : undefined, reply: footReply(m) },
                },
              }} />
              {m.text && replyTo(m, false, linesTo(to), end !== undefined)}
            </>)
          ), end !== undefined && end === lastReply, own || m.role === "assistant" ? marks(m, own) : undefined);
        });
      }).map((node, i) => <Fragment key={chat.messages[i]!.id}>{restartRows(chat.messages[i]!.id)}{node}</Fragment>)}
      {restartRows(null)}
      {headless && !writing && <li>{speakerHead}</li>}
      {streaming.filter(([, s]) => s.text).map(([mid, s], i) => (
        // The speaker stands in the first streamed row, as it does in the finished one.
        <li key={`s:${mid}`} data-move={mid} className="relative flex flex-col gap-2"><ReadingMark id={mid} />{headless && i === 0 && speakerHead}<PictureContext.Provider value={pictures.last}><Prose text={s.text} caret /></PictureContext.Provider></li>
      ))}
      {(after || answeredLoose.length > 0) && <li className="flex flex-col gap-2">{answeredWords(answeredLoose)?.map((a) => <AnsweredLine key={a.id} text={a.text} at={a.at} />)}{after}</li>}
      <PendingBubbles topics={topics} pending={shownPending} running={running} name={speakerName(crew.speaker)} known={crew.known} onDismissPending={onDismissPending} onRetryPending={onRetryPending} onEditPending={onEditPending} onTakeBack={onTakeBack} behind={(uuid) => restarts.filter((r) => r.after === uuid).map(restartRow)} />
      {((busy && (doing || !tidying)) || chat.retry) && <li key="live" className="min-h-6">{chat.retry ? <SystemRow text={retryNote(chat.retry, connection)} /> : doing && <NowRow {...doing} onOpenWorker={ctx.onOpenWorker} />}</li>}
    </ol>
  );
}

/** True when nothing was said yet and nothing is on its way (the empty-state greeting shows). */
export function isEmptyChat(view: ChatView, earlier: Earlier, hasTranscript: boolean, pendingCount: number): boolean {
  const { chat } = view;
  return !(hasTranscript && earlier.before !== null) && olderThanLive(earlier.items, chat).length === 0 && chat.messages.length === 0
    && Object.keys(chat.streaming).length === 0 && pendingCount === 0 && chat.turn !== "running";
}
