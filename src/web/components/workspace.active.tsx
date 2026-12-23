import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { shiftMarks } from "../../attachments/picture.marks.ts";
import { ApprovalReadOnlyHint } from "@/components/approval.parts.tsx";
import { showsHistory, useSessionActions } from "@/components/manager.session.actions.tsx";
import { ScrollPane } from "@/components/scroll.pane.tsx";
import { approvalIdsInChat } from "@/lib/chat.system.ts";
import { slimLabel } from "@/components/activity.team.compact.tsx";
import { JumpToEnd, useAnswerScroll } from "@/components/workspace.answer.scroll.tsx";
import { usePhone } from "@/lib/phone.use.ts";
import { headTitle } from "@/lib/workspace.title.ts";
import { AnsweredCards, PinnedCards } from "@/components/manager.session.cards.tsx";
import { crashMaxOf, systemRows } from "@/components/manager.session.model.tsx";
import { SystemRow } from "@/components/manager.chat.list.tsx";
import { useManagerSession } from "@/components/manager.session.state.tsx";
import { ActivityStrip, jumpToDelegation } from "@/components/workspace.activity.tsx";
import { WorkerPanel } from "@/components/workspace.worker.panel.tsx";
import { findWorker, mergeWorkers, useSessionWorkers } from "@/lib/workspace.workers.ts";
import { ChatThread, isEmptyChat, type Crew } from "@/components/workspace.chat.tsx";
import { JourneyCard } from "@/components/workspace.journey.tsx";
import { ChangesPill } from "@/components/workspace.changes.pill.tsx";
import { ChatOptions } from "@/components/workspace.chips.tsx";
import { CENTRAL_AGENT_HINT, CENTRAL_NAME, isCentralRow, replyPlaceholder } from "@/lib/central.ts";
import { focusComposer, WorkspaceComposer, type ComposerFill, type ComposerInsert } from "@/components/workspace.composer.tsx";
import { SimilarRequest, useDraftText } from "@/components/request.similar.tsx";
import { UsualRequest } from "@/components/request.usual.tsx";
import { SubtitleBar } from "@/components/subtitle.bar.tsx";
import { Greeting, Starters } from "@/components/workspace.empty.tsx";
import { ChatDock } from "@/components/workspace.dock.tsx";
import { UndoDeleteToast } from "@/components/chat.attachments.delete.tsx";
import { GoesOnFrom, LeftToast, NearlyFull } from "@/components/workspace.next.chat.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { ActiveHeaderActions } from "@/components/workspace.active.header.tsx";
import { WorkBoard } from "@/components/work.board.tsx";
import { ShellDrawer } from "@/components/bgshell.drawer.tsx";
import { useShells } from "@/lib/shells.client.ts";
import { useBoard } from "@/lib/board.client.ts";
import { useWidgetShown } from "@/lib/dock.running.ts";
import { madeFiles } from "@/lib/made.files.ts";
import { useCheckedReports } from "@/lib/answer.evidence.ts";
import { NextStepLine } from "@/components/workspace.next.step.tsx";
import { CHAT_COLUMN, READING_LINES, useChatDock } from "@/lib/workspace.layout.ts";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { ConnectingSkeleton, Gone, HostDownCard, LiveAnnouncer, ProblemCard, ReconnectingStrip } from "@/components/workspace.states.tsx";
import { ActiveStrips } from "@/components/workspace.active.strips.tsx";
import { BudgetStrip } from "@/components/workspace.budget.strip.tsx";
import { HostDownBar, useHostState } from "@/components/workspace.host.bar.tsx";
import { SideQuestion } from "@/components/workspace.side.question.tsx";
import { useSideQuestion } from "@/lib/side.question.ts";
import { SilentLine } from "@/components/workspace.silent.tsx";
import { stoppedByBudget, wentOnLine } from "@/lib/budget.stop.ts";
import { useNow } from "@/lib/now.ts";
import { useRunsOut } from "@/lib/usage.speed.ts";
import { useSilentCheck } from "@/lib/workspace.silent.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useChatLocate, type LocateTarget } from "@/lib/chat.locate.ts";
import { useChatPlace } from "@/lib/chat.place.ts";
import { CHAT_KEYS_ATTR, useChatKeys } from "@/lib/chat.keys.ts";
import { ComposerFold, useComposerFold } from "@/components/workspace.composer.fold.tsx";
import { PathContext } from "@/lib/chat.paths.context.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { planMessageId } from "@/lib/approval.summary.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { useSessionSmart } from "@/lib/smart.client.ts";
import { refreshInbox, useDeviceNames, useInbox } from "@/lib/use.managers.ts";
import { useAttachments } from "@/lib/workspace.attach.ts";
import { takeDraft } from "@/lib/workspace.draft.ts";
import { chatDraftKey, clearDraft } from "@/lib/chat.draft.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import { setPermissionMode, type WorkspaceRoot } from "@/lib/workspace.client.ts";
import { StoppedLine } from "@/components/answer.parts.tsx";
import { lastStop, stoppedAsleep } from "@/lib/answer.facts.ts";
import { useChatMeta } from "@/lib/workspace.meta.ts";
import { TurnErrorLine } from "@/components/turn.error.line.tsx";
import { agentKeyOf, classifyProblem, pausedNote, pausedResumable, rememberAgent, rememberModel, usageNote, type AgentKey } from "@/lib/workspace.model.ts";
import { useWorkspaceSend } from "@/lib/workspace.send.ts";
import { uuidFor, useUnsent, type Unsent } from "@/lib/workspace.unsent.ts";
import { modeBackLine } from "@/lib/workspace.task.mode.ts";
import { mentionCandidates } from "@/lib/workspace.mention.ts";
import { useKnownPaths } from "@/lib/workspace.mention.known.ts";
import { speakerName, speakerOf } from "@/lib/workspace.persona.ts";
import { botsOf, earlierCalls, taskText, teamOf, useTeamData, workingNow } from "@/lib/workspace.team.ts";
import { liveShells, reconcileShells } from "@/lib/workspace.background.ts";
import { activityOf, withAnchors, botNamesOf, callsOf, outcomeOf, repliesOf, spanOf, summaryOf, totalsOf, workersOf } from "@/lib/workspace.turn.ts";

const CRASH_REASONS = ["crash", "crash-loop", "crash-unsafe", "startup-failed"];

interface Props {
  id: string; root: WorkspaceRoot | undefined; divisions: { id: string; name: string }[]; changes: ChangesState; onOpenChanges: (entryId: string) => void;
  insert?: ComposerInsert; onBrowse?: () => void;
  /** Opens a project file in the editor (a mention chip, a file a bot touched). */
  onOpenFile?: (path: string) => void;
  /** Opens the sign-in sheet; `retry` runs once the sign-in finished. */
  onSignIn?: (retry: () => void) => void;
  /** Changes when the recents poll sees this chat's session move (its workers by heartbeat); re-reads the session-file workers. */
  filesRev?: string;
}

/** One live chat: thread, approvals, banners for every state, and the composer with its chips. */
export function ActiveChat({ id, root, divisions, changes, onOpenChanges, insert, onBrowse, onSignIn, onOpenFile, filesRev = "" }: Props) {
  const raw = useManagerSession(id);
  // Without a child of its own the host lists none of the session's workers (they may run in a terminal that resumed
  // it): the session's own files (heartbeats + subagents/) are the source, as in the terminal view.
  const sid = raw.manager && raw.manager.pid === null ? raw.manager.sessionId ?? raw.manager.id : undefined;
  const files = useSessionWorkers(sid, filesRev);
  const s = files.length ? { ...raw, view: { ...raw.view, workerViews: mergeWorkers(raw.view.workerViews, files) } } : raw;
  const act = useSessionActions(id);
  const smart = useSessionSmart(id);
  const meta = useChatMeta(id);
  const hidePaths = usePrivacy();
  const attach = useAttachments(root?.id);
  // Nothing runs that could take a message: it goes back into the box, and the bar over the box says why.
  const out = useWorkspaceSend(id, (key) => { refreshInbox(); const back = editPending(key); if (back) setUnsent(back); });
  const [unsent, setUnsent] = useUnsent(id);
  const side = useSideQuestion(id);
  /** A message that was not sent, or was taken back, goes into the box again, in front of anything typed since, with its pictures and their numbers. */
  function editPending(key: string): Unsent | null {
    const back = out.take(key);
    if (!back) return null;
    const before = attach.restore(back.images);
    const text = shiftMarks(back.text, back.images.length, before);
    setFill((f) => ({ text, n: (f?.n ?? 0) + 1, prefix: true, gap: "\n" }));
    return { uuid: back.uuid, text };
  }
  const takeBack = (key: string, change: boolean) => void out.back(key).then((gone) => { if (gone && change) editPending(key); else focusComposer(); });
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  const readOnly = useWriteMode() === false;
  const host = useHostState();
  const runsOut = useRunsOut(s.view.chat.rateLimit, s.view.chat.turn === "running" || workingNow(s.view.workerViews).length > 0, useNow());
  // Only helpers the host runs: those of a session a terminal holds cannot be asked or stopped from here.
  const hosted = files.length ? null : s.view.workerViews;
  useSilentCheck(id, hosted, s.setWorkers);
  const { scroll, standing, answer, newAt } = useAnswerScroll(id, s.view.chat, act.earlier.items);
  useChatKeys(scroll);
  const draft = useDraftText();
  const phone = usePhone();
  // The request card is drawn (not hidden for this chat), so on a phone it can carry the team line.
  const [cardShown, setCardShown] = useState(false);
  // Plain Claude has no team; a manager or division chat reads its division and the bots' spend.
  const teamData = useTeamData(s.manager?.sessionId ?? s.manager?.id, !!s.manager && s.manager.agent !== "claude");
  const [fill, setFill] = useState<ComposerFill>();
  // A message handed over by Open on the "already running" confirm waits in the box, unsent.
  useEffect(() => { const d = takeDraft(id); if (d) { const before = attach.restore(d.images); setFill({ text: shiftMarks(d.text, d.images.length, before), n: 1 }); } }, [id]);
  const [mode, setMode] = useState<string | null>(null);
  // The host's own `mode` event is the truth once it arrives.
  useEffect(() => { setMode(null); }, [meta.permissionMode]);
  const [modeError, setModeError] = useState<string | null>(null);
  // The owner pressed Stop on the turn now ending: it ends as "Stopped", not as a green "Done". Cleared by the next send.
  const [stopped, setStopped] = useState(false);
  const [modeNote, setModeNote] = useState<string | null>(null);
  // The worker whose live panel is open (task id), from a card, tree row, strip chip or team row.
  const [openWorker, setOpenWorker] = useState<string | null>(null);
  // The background command whose drawer is open (task id), from a shell chip or a board row.
  const [openShell, setOpenShell] = useState<string | null>(null);
  // The dock sits beside the chat when the chat area is wide (remembered), else it is a drawer; `?board=1` opens the overlay Work board.
  // The board reads on mount, at every turn end and when a worker changes (the closing card and the dock's Work card need it).
  const dock = useChatDock();
  // The docked Overview's Working now card already shows the team: the strip then speaks only for a stuck worker.
  // A helper's view or the Work board takes the Overview's place beside the chat (it comes back after), or lies over the conversation:
  // the message box stays in reach either way.
  const panelWorker = findWorker(openWorker, s.view.workerViews);
  const viewing = !!panelWorker || dock.board;
  const place = dock.docked ? "side" as const : "sheet" as const;
  const showWorker = (task: string | null) => { if (task && dock.drawerOpen) dock.close(); setOpenWorker(task); };
  const overviewShown = dock.docked && dock.open && !viewing;
  const runningShown = useWidgetShown("now", overviewShown);
  const board = useBoard(id, { turns: s.view.footers.length, workers: (s.view.workerViews ?? []).map((w) => `${w.taskId}:${w.status}`).join() });
  const ended = (s.view.workerViews ?? []).filter((w) => w.endedAt).length;
  const checked = useCheckedReports(id, ended > 0, `${s.view.footers.length}:${ended}`);
  // What the host knows of the running shells (progress, expected time); read only while a shell runs, the board is open or a drawer is.
  const shellInfos = useShells(id, s.view.shells.length > 0 || dock.open || dock.board || openShell !== null);
  const requests = inbox.requests.filter((r) => r.managerId === id);
  const history = showsHistory({ ready: s.load.state === "ready", hasTranscript: !!s.manager?.transcriptPath, messages: s.view.chat.messages.length, earlier: act.earlier });
  useEffect(() => { if (history) act.actions.loadEarlier(); }, [history]);
  // A chat that no longer exists keeps no draft.
  useEffect(() => { if (s.load.state === "not-found") clearDraft(chatDraftKey(id)); }, [s.load.state]);
  // Show in chat, and a link's `?locate=` once the first page of history is in.
  const shown = s.load.state === "ready" && !!s.manager && !history;
  // Without a link that names a message, a chat opens where he last read. Not while its first page loads; a later one is his own.
  const [placed, setPlaced] = useState(false);
  useEffect(() => { if (shown && !act.earlier.loading) setPlaced(true); }, [shown, act.earlier.loading]);
  useChatPlace(id, scroll, { ready: placed, answer: answer.mark, unread: answer.unread, loadEarlier: act.loadEarlier });
  // The message he thought unsent did arrive (the service died after it took it): nothing is left to send.
  const arrived = !!unsent && [...s.view.chat.messages, ...act.earlier.items].some((x) => x.id === unsent.uuid);
  useEffect(() => { if (arrived) { setUnsent(null); attach.clear(); setFill((f) => ({ text: "", n: (f?.n ?? 0) + 1 })); } }, [arrived]);
  const locator = useChatLocate(act.loadEarlier, shown && !act.earlier.loading);

  const waiting = s.approvals.filter((a) => a.status === "pending").length + requests.filter((r) => r.status === "pending").length;
  const fold = useComposerFold(phone && waiting > 0, `${fill?.n ?? 0}:${insert?.n ?? 0}`);
  const before = useRef(waiting);
  // An answered card takes the focus with it: put it back where the owner types.
  useEffect(() => { if (before.current > 0 && waiting === 0) focusComposer(); before.current = waiting; }, [waiting]);

  // Bare @names (Makefile, @scope/pkg) become chips only once the project shows they exist.
  const said = [...s.view.chat.messages.filter((x) => x.role === "user").map((x) => x.text), ...act.earlier.items.filter((x) => x.role === "user").map((x) => x.text), ...out.pending.map((p) => p.text)];
  const known = useKnownPaths(root?.id, said.flatMap(mentionCandidates), changes.entries.flatMap((e) => e.files.map((f) => f.path)));

  // The same objects while they say the same: every row of the chat is drawn again when one of these changes (ChatThread keeps its rows).
  const paths = useMemo(() => ({ root: root?.id, onOpenFile }), [root?.id, onOpenFile]);
  const logFor = useCallback<NonNullable<Crew["logFor"]>>((w) => (files.includes(w) && sid ? { managerId: sid, terminal: true } : { managerId: id, terminal: false }), [files, sid, id]);
  const changesOf = useCallback((uuid: string) => <ChangesPill entry={changes.byTurn(uuid)} onOpen={onOpenChanges} undo={readOnly || !root ? undefined : { root: root.id, entries: changes.entries, onEntry: changes.upsert }} />, [changes.entries, onOpenChanges, readOnly, root?.id]);

  if (s.load.state === "loading" || (s.load.state === "ready" && !s.manager)) return <ConnectingSkeleton />;
  if (s.load.state === "not-found" || s.load.state === "outside") return <Gone root={root} />;
  if (s.load.state === "host-down") return <HostDownCard cause={s.load.cause} stoppedByOwner={s.load.stoppedByOwner} canStart={!readOnly} onStarted={s.reload} />;
  if (s.load.state === "error") return <ProblemCard problem="other" detail={s.load.message} onRetry={s.reload} />;
  const m = s.manager!;
  const { chat } = s.view;
  const sending = out.pending.some((x) => !x.error && x.back !== "done" && !(x.uuid && chat.messages.some((msg) => msg.id === x.uuid)));
  const empty = isEmptyChat(s.view, act.earlier, m.transcriptPath !== null, out.pending.length);
  const crashed = m.status === "exited" && !!m.exit && CRASH_REASONS.includes(m.exit.reason);
  const turnRuns = !crashed && !stoppedByBudget(m) && chat.turn === "running"; // a dead child answers nothing: no stuck Working/Stop
  const working = !crashed && (turnRuns || sending);
  const startup = crashed && m.exit?.reason === "startup-failed" ? classifyProblem(m.exit.problem) : null;
  const usage = runsOut ?? usageNote(chat.rateLimit);
  // A chat the spending limit stopped says so once, over the message box; its error line and health item would only repeat it.
  const budgetStop = stoppedByBudget(m) && !sending;
  const paused = pausedNote(m, sending);
  // An approval with its own card in the chat is answered there; the pinned and answered copies would only repeat it.
  const inChat = approvalIdsInChat(chat.messages.map((x) => x.text));
  const cards = { approvals: s.approvals.filter((x) => !inChat.has(x.id)), requests, deviceNames, readOnly };
  const team = teamData.divisions && teamOf(m.agent, teamData.divisions.items);
  const pool = teamData.divisions?.pool ?? [];
  const central = isCentralRow(m); // Central: fixed name, its own starters, no agent switch
  const speaker = { ...speakerOf(team), ...(central ? { call: CENTRAL_NAME } : m.callName ? { call: m.callName } : {}), ...(m.animal ? { animal: m.animal } : {}) };
  // The live strip and the faces read the last reply: its hand-offs, their workers, and how the turn ended.
  const lastReply = repliesOf(chat.messages).at(-1);
  const lastCalls = lastReply ? callsOf(lastReply, chat) : [];
  const turnWorkers = workersOf(lastCalls, s.view.workerViews);
  const activity = activityOf(working, s.view.workerViews, turnWorkers, pool, s.view.workers);
  // A background command (a full test run) keeps the chat live too: the strip names it, so a spinner never spins without a reason.
  // The host knows which of them still run: a command it found finished is no spinner, and it shows as "ended".
  const { running: shells, ended: endedShells } = reconcileShells(liveShells(s.view.shells, Date.now()), shellInfos, Date.now());
  const live = working || workingNow(s.view.workerViews).length > 0 || shells.length > 0;
  const idleShell = shells.length > 0 && !working && activity.bots.length === 0;
  const totals = lastReply ? totalsOf(s.view.footers, lastReply.ids) : {};
  const outcome = outcomeOf(totals, stopped || lastStop(chat.messages, s.view.footers) !== null, !!lastReply && lastReply.ids.some((x) => chat.messages.find((msg) => msg.id === x)?.error));
  const summary = team && totals.ms !== undefined ? summaryOf(botNamesOf(lastCalls).length, spanOf(totals.ms, turnWorkers), totals.costUsd) : undefined;
  const ask = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1, prefix: true }));
  /** Retry after an answer that changed files: the message waits in the box, in front of anything typed since. */
  const refill = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1, prefix: true, gap: "\n" }));
  const canSend =!readOnly && m.status !== "exited";
  const crew: Crew = {
    speaker, pool, roster: team?.roster.filter((n) => !pool.find((p) => p.name === n)?.disabled) ?? [], model: chat.servedModel ?? meta.model ?? m.model ?? undefined, mood: live ? (idleShell ? "waiting" : activity.mood) : outcome ?? undefined,
    entries: changes.entries, spend: teamData.spend, known, onOpenFile, onOpenChanges, onAsk: team ? ask : undefined, hidePaths,
    workers: s.view.workerViews, groups: s.view.workers, onOpenWorker: showWorker, card: board.board?.card ?? null, checked,
    logFor,
  };
  const runMood = idleShell ? "waiting" : activity.mood;
  const runLabel = idleShell ? "Waiting on a background command" : activity.label;
  const strip = team && { speaker, live, mood: runMood, label: runLabel, summary, outcome, onOpenWorker: showWorker, team: { workers: s.view.workerViews, pool, entries: changes.entries, lastUserId: lastReply?.user, hidePaths, onOpenChanges } };
  /** On a phone the request card and the "2 working" line are one bar: the card. */
  const joined = phone && live && !!strip;
  const dockData = {
    team: team ? { team, bots: botsOf(team, pool, s.view.workerViews, teamData.spend), managerId: id, workers: s.view.workerViews, readOnly, onWorkers: s.setWorkers, hidePaths, onOpenWorker: showWorker, onJump: jumpToDelegation } : undefined,
    root: m.cwd, // the chat's own folder: a link without `root` leaves the page on another project
    run: { speaker, live, waiting: waiting > 0, mood: runMood, label: runLabel, shells, shellInfos, ended: endedShells, managerId: id, readOnly, onOpenShell: setOpenShell, onOpenWorker: showWorker, bots: withAnchors(activity.bots, earlierCalls(act.earlier.items, s.view.workerViews)).map((b) => (b.task ? { ...b, task: taskText(b.task, hidePaths) } : b)) },
    session: { model: crew.model, requested: meta.model ?? m.model ?? undefined, usedPct: chat.contextPct, costUsd: chat.costUsd, today: smart.today },
    board: board.board, onOpenBoard: dock.openBoard, onLeave: () => { if (dock.drawerOpen) dock.close(); },
    files: { managerId: id, refresh: `${chat.messages.length}:${Object.values(chat.tools).filter((t) => t.images).length}`, onLocate: (t: LocateTarget) => { if (dock.drawerOpen) dock.close(); locator.locate(t); },
      made: madeFiles(changes.entries, id), onOpenFile: (path: string) => { if (dock.drawerOpen) dock.close(); onOpenFile?.(path); } },
  };
  const sideView = panelWorker
    ? <WorkerPanel place={place} managerId={files.includes(panelWorker) && sid ? sid : id} terminal={files.includes(panelWorker)} worker={panelWorker} workers={s.view.workerViews} groups={s.view.workers} pool={pool} hidePaths={hidePaths} readOnly={readOnly} onClose={() => setOpenWorker(null)} onOpenWorker={setOpenWorker} onWorkers={s.setWorkers} relayVia={speakerName(speaker)} />
    : dock.board && <WorkBoard place={place} board={board.board} loading={board.loading} error={board.error} onClose={() => dock.setBoard(false)} shells={shellInfos} onOpenShell={setOpenShell} />;
  const changeMode = (next: Parameters<typeof setPermissionMode>[1], task = false) => {
    setModeError(null);
    setPermissionMode(id, next, task).then((r) => { if (!task) setMode(next);setModeNote(r.applied === "next-start" && !task ?"Applies at next start." : null); }, (e: unknown) => setModeError(whyOf(e)));
  };
  const after = (
    <>
      {stoppedAsleep(m, chat.messages, act.earlier.items) && <StoppedLine by="owner" />}
      {!startup && systemRows(m, crashMaxOf(m), chat.messages.flatMap((x) => (x.system ? [x.system] : []))).map((r) => <SystemRow key={r.key} text={r.text} />)}
      <AnsweredCards {...cards} approvals={[]} />
    </>
  );
  return (
    <div ref={dock.layoutRef} className="flex min-h-0 flex-1">
    <div {...{ [CHAT_KEYS_ATTR]: "" }} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <LiveAnnouncer name={speakerName(speaker)} signal={{ live, waiting: activity.mood === "waiting" ? activity.bots.length : 0, outcome }} />
      <ActiveHeaderActions dock={dock} live={live} title={central ? null : taskText(headTitle(m, board.board?.journeys) ?? "", hidePaths) || null} />
      <ShellDrawer taskId={openShell} shells={shellInfos} managerId={id} readOnly={readOnly} onClose={() => setOpenShell(null)} />
      {m.lastError && !(stoppedByBudget(m) && m.lastError.class === "interrupted") && <div className={`${CHAT_COLUMN} pt-2`}><TurnErrorLine error={m.lastError} conn={m.conn?.name} /></div>}
      {s.reconnecting && <div className={`${CHAT_COLUMN} pt-2`}><ReconnectingStrip /></div>}
      {locator.note && <div className={`${CHAT_COLUMN} pt-2`}><p role="status" className="text-sm text-muted-foreground">{locator.note} <button type="button" onClick={locator.clearNote} className="underline">Dismiss</button></p></div>}
      {!empty && !startup && board.board?.journeys?.length ? <div ref={scroll.aboveRef} className={`${CHAT_COLUMN} pt-2 pb-1`}><JourneyCard key={id} chatId={id} journeys={board.board.journeys} hidePaths={hidePaths} onAnswer={fold.write} folded={!scroll.atBottom} onShown={setCardShown}
        team={joined ? { word: slimLabel(workingNow(s.view.workerViews).length, live), node: <ActivityStrip {...strip!} /> } : undefined} /></div> : null}
      <PathContext.Provider value={paths}>
      <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollPane scroll={standing ? { ...scroll, atBottom: true } : scroll} className="overscroll-contain">
        <div className={`${CHAT_COLUMN} ${READING_LINES} py-6`}>
          {!act.earlier.before && <GoesOnFrom from={m.continuedFrom} hidePaths={hidePaths} />}
          {empty ? (!startup && <div className="flex flex-col gap-5 pt-[12vh]"><Greeting /><Starters central={central} onPick={(text) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))} /></div>)
            : <ChatThread fates={board.board?.fates} newAt={newAt} crew={crew} sys={{ approvals: s.approvals, deviceNames, readOnly }} connection={m.conn?.name} running={turnRuns} footer={changesOf} answered={cards.approvals.filter((x) => x.status !== "pending")} onRefill={refill} view={s.view} earlier={act.earlier} onLoadEarlier={act.actions.loadEarlier} hasTranscript={m.transcriptPath !== null} pending={out.pending} onDismissPending={out.dismiss} onRetryPending={canSend ? (key) => { setStopped(false); out.retry(key); } : undefined} onEditPending={editPending} onTakeBack={canSend ? takeBack : undefined} after={after} onRetry={!canSend ? undefined :(t) => { setStopped(false); out.send(t); }} />}
          {startup && <ProblemCard readOnly={readOnly} problem={startup} detail={m.exit?.detail ?? "Claude could not start."} onRetry={() => act.actions.recover("resume")} onSignIn={onSignIn && (() => onSignIn(() => act.actions.recover("resume")))} />}
        </div>
      </ScrollPane>
      {/* In place of ScrollPane's wordless arrow while the view stands on a new answer. */}
      {standing && <JumpToEnd onJump={scroll.jump} />}
      {place === "sheet" && sideView}
      </div>
      </PathContext.Provider>
      <div className="pb-[env(safe-area-inset-bottom)]">
        <div data-composer-stack="" className={`${CHAT_COLUMN} flex flex-col gap-2 pt-2 pb-6 max-sm:pb-2`}>
          <HostDownBar host={host} canStart={!readOnly} onStarted={s.reload} />
          {budgetStop && <BudgetStrip manager={m} smart={smart} readOnly={readOnly} busy={act.busy === "recover"} onGoOn={() => act.actions.recover("resume", true)} />}
          <SilentLine managerId={id} workers={hosted} pool={pool} hidePaths={hidePaths} readOnly={readOnly} onAsk={(t) => { scroll.follow(); void out.send(t, undefined, false, true); }} onWorkers={s.setWorkers} />
          <ActiveStrips health={budgetStop ? s.health.filter((h) => h.code !== "budget-paused") : s.health} startupFailed={!!startup} crashed={crashed} stopped={m.status === "exited"} readOnly={readOnly} act={act} paused={paused} canResume={pausedResumable(m, sending)} modeNote={modeBackLine(m.modeBack, chat.messages) ?? modeNote} wentOn={wentOnLine(m.wentOnAt)} usage={usage} modeError={modeError} onDismissModeError={() => setModeError(null)} />
          {m.mode === "chat" && <NearlyFull manager={m} usedPct={chat.contextPct} root={root?.id} working={live || waiting > 0} readOnly={readOnly} />}
          <PinnedCards {...cards} planId={planMessageId(chat.messages)} cwd={m.cwd} />
          {strip && !(joined && cardShown) && <ActivityStrip {...strip} team={{ ...strip.team, ...(runningShown ? { compact: "alert", workers: hosted ? hosted.filter((w) => !w.stalled) : strip.team.workers } : { compact: "slim" }) }} />}
          {readOnly && <ApprovalReadOnlyHint />}
          <SubtitleBar box={scroll.ref} managerId={id} />
          <NextStepLine chat={id} draft={draft} board={board.board} live={live} overview={overviewShown} quiet={!canSend || empty || crashed || budgetStop || waiting > 0 || host !== "up" || !!side.aside || attach.items.length > 0} hidePaths={hidePaths} onWrite={(text) => { ask(text); focusComposer(); }} />
          <SimilarRequest draft={draft} />
          <UsualRequest draft={draft} project={root?.id} />
          {side.aside && <SideQuestion aside={side.aside} onClose={() => { side.close(); focusComposer(); }} onRetry={() => side.ask(side.aside!.question)} />}
          <ComposerFold fold={fold}><WorkspaceComposer
            onDraft={draft.type}
            managerId={id}
            draftKey={chatDraftKey(id)}
            allowQuestion
            onSend={(t, images, question, dictated, landed) => { setStopped(false); scroll.follow(); return out.send(t, images, false, question, dictated, landed, uuidFor(unsent, t)); }}
            onAside={readOnly || side.running ? undefined : side.ask}
            unsent={unsent ? { ready: host === "up" && shown && !act.earlier.loading, gone: () => setUnsent(null) } : undefined}
            onSendNow={(t, images, question, dictated, landed) => { setStopped(false); scroll.follow(); return out.send(t, images, true, question, dictated, landed); }}
            working={working}
            waiting={waiting > 0}
            onStop={() => { setStopped(true); act.actions.interrupt(); }}
            onNewChat={() => { location.hash = workspaceHref(root?.id); }}
            meta={meta}
            attach={attach}
            fill={fill}
            insert={insert}
            placeholder={replyPlaceholder(central, speakerName(speaker))}
            onBrowse={onBrowse}
            blockedReason={readOnly ? "This dashboard is read-only, so messages cannot be sent here." : m.status === "exited" && !startup ? "This chat is stopped. Resume it to continue." : undefined}
            options={<ChatOptions agent={m.agent} cwd={m.cwd}
              role={central ? { fixed: CENTRAL_NAME, reason: CENTRAL_AGENT_HINT } : { value: agentKeyOf(m, divisions), cwd: m.cwd, confirm: true, onPick: (k: AgentKey) => { if (root) rememberAgent(root.id, k); location.hash = workspaceHref(root?.id, undefined, { agent: k }); } }}
              model={{ picked: m.model, running: chat.servedModel ?? meta.model ?? undefined, busy: smart.modelBusy, onPick: (pick) => { smart.onModel(pick); if (root) rememberModel(root.id, pick); } }}
              mode={{ changed: mode, running: meta.permissionMode, picked: m.permissionMode, live: m.pid !== null, onPick: changeMode, task: { on: !!m.modeTask, back: m.modeTask?.back, onPick: () => changeMode("bypassPermissions", true) } }} />}
          /></ComposerFold>
        </div>
      </div>
    </div>
    {place === "side" && sideView}
    {overviewShown && <ChatDock docked {...dockData} focus={dock.focus} onFocused={dock.focused} />}
    <UndoDeleteToast />
    <LeftToast chat={id} />
    <SidePanel open={dock.drawerOpen} title="Overview" onClose={dock.close}><div className="min-h-0 flex-1 overflow-y-auto"><ChatDock docked={false} {...dockData} focus={dock.focus} onFocused={dock.focused} /></div></SidePanel>    </div>
  );
}
