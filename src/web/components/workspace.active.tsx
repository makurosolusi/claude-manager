import { useEffect, useRef, useState } from "react";
import { CircleAlert, ListChecks, Pause } from "lucide-react";
import { ApprovalReadOnlyHint } from "@/components/approval.parts.tsx";
import { showsHistory, useSessionActions } from "@/components/manager.session.actions.tsx";
import { ScrollPane } from "@/components/scroll.pane.tsx";
import { approvalIdsInChat } from "@/lib/chat.system.ts";
import { useStickToEnd } from "@/lib/stick.bottom.use.ts";
import { AnsweredCards, PinnedCards } from "@/components/manager.session.cards.tsx";
import { HealthStrip } from "@/components/manager.session.health.tsx";
import { crashMaxOf, systemRows } from "@/components/manager.session.model.tsx";
import { SystemRow } from "@/components/manager.chat.list.tsx";
import { useManagerSession } from "@/components/manager.session.state.tsx";
import { ActivityStrip, jumpToDelegation } from "@/components/workspace.activity.tsx";
import { WorkerPanel } from "@/components/workspace.worker.panel.tsx";
import { findWorker, mergeWorkers, useSessionWorkers } from "@/lib/workspace.workers.ts";
import { ChatThread, isEmptyChat, type Crew } from "@/components/workspace.chat.tsx";
import { ChangesPill } from "@/components/workspace.changes.pill.tsx";
import { AgentChip, ModeChip, ModelChip } from "@/components/workspace.chips.tsx";
import { focusComposer, WorkspaceComposer, type ComposerFill, type ComposerInsert } from "@/components/workspace.composer.tsx";
import { Greeting, Starters } from "@/components/workspace.empty.tsx";
import { HeaderSlot, IconButton } from "@/components/workspace.header.tsx";
import { WorkBoard } from "@/components/work.board.tsx";
import { ShellDrawer } from "@/components/bgshell.drawer.tsx";
import { useShells } from "@/lib/shells.client.ts";
import { useBoard } from "@/lib/board.client.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { ContextMeter, TeamBadge } from "@/components/workspace.team.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { ConnectingSkeleton, CrashedStrip, HostDownCard, LiveAnnouncer, ProblemCard, ReconnectingStrip, Strip, UsageStrip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { planMessageId } from "@/lib/approval.summary.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { useSessionSmart } from "@/lib/smart.client.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";
import { useAttachments } from "@/lib/workspace.attach.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import { setPermissionMode, type WorkspaceRoot } from "@/lib/workspace.client.ts";
import { useChatMeta } from "@/lib/workspace.meta.ts";
import { errorLine } from "@/lib/managers.status.ts";
import { agentKeyOf, classifyProblem, pausedNote, rememberModel, usageNote, type AgentKey } from "@/lib/workspace.model.ts";
import { useWorkspaceSend } from "@/lib/workspace.send.ts";
import { mentionCandidates } from "@/lib/workspace.mention.ts";
import { useKnownPaths } from "@/lib/workspace.mention.known.ts";
import { speakerOf } from "@/lib/workspace.persona.ts";
import { botsOf, earlierCalls, taskText, teamOf, useTeamData, workingNow } from "@/lib/workspace.team.ts";
import { liveShells } from "@/lib/workspace.background.ts";
import { activityOf, withAnchors, botNamesOf, callsOf, outcomeOf, repliesOf, spanOf, summaryOf, totalsOf, workersOf } from "@/lib/workspace.turn.ts";
import { SEND_TO_TEAM } from "@/lib/workspace.hero.ts";

const CRASH_REASONS = ["crash", "crash-loop", "crash-unsafe", "startup-failed"];
/** Chat column: the same 760 px reading width as claude.ai. */
const COLUMN = "mx-auto w-full max-w-[760px] px-4";

function Gone({ root }: { root: WorkspaceRoot | undefined }) {
  return (
    <div className="mx-auto flex max-w-[560px] flex-col items-center gap-3 px-4 py-16 text-center">
      <h2 className="text-lg font-medium">This chat is not available</h2>
      <p className="text-sm text-muted-foreground">It may have been removed, or it is open outside the dashboard.</p>
      <a href={workspaceHref(root?.id)} className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground max-sm:min-h-11">Start a new chat</a>
    </div>
  );
}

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
  const out = useWorkspaceSend(id);
  const meta = useChatMeta(id);
  const hidePaths = usePrivacy();
  const attach = useAttachments(root?.id);
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  const readOnly = useWriteMode() === false;
  const scroll = useStickToEnd(s.view.chat.messages.length);
  // Plain Claude has no team; a manager or division chat reads its division and the bots' spend.
  const teamData = useTeamData(s.manager?.sessionId ?? s.manager?.id, !!s.manager && s.manager.agent !== "claude");
  const [fill, setFill] = useState<ComposerFill>();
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
  // The Work board: `?board=1` opens it. It reads on mount, at every turn end and when a worker changes (the closing card needs it too).
  const [boardOpen, setBoardOpen] = useState(() => parseHash(location.hash).params.get("board") === "1");
  // A link to this same chat with `?board=1` (the sidebar menu) does not remount it: follow the hash.
  useEffect(() => {
    const open = () => { if (parseHash(location.hash).params.get("board") === "1") setBoardOpen(true); };
    addEventListener("hashchange", open);
    return () => removeEventListener("hashchange", open);
  }, []);
  const board = useBoard(id, { turns: s.view.footers.length, workers: (s.view.workerViews ?? []).map((w) => `${w.taskId}:${w.status}`).join() });
  // What the host knows of the running shells (progress, expected time); read only while a shell runs, the board is open or a drawer is.
  const shellInfos = useShells(id, s.view.shells.length > 0 || boardOpen || openShell !== null);
  const requests = inbox.requests.filter((r) => r.managerId === id);
  const history = showsHistory({ ready: s.load.state === "ready", hasTranscript: !!s.manager?.transcriptPath, messages: s.view.chat.messages.length, earlier: act.earlier });
  useEffect(() => { if (history) act.actions.loadEarlier(); }, [history]);

  const waiting = s.approvals.filter((a) => a.status === "pending").length + requests.filter((r) => r.status === "pending").length;
  const before = useRef(waiting);
  // An answered card takes the focus with it: put it back where the owner types.
  useEffect(() => { if (before.current > 0 && waiting === 0) focusComposer(); before.current = waiting; }, [waiting]);

  // Bare @names (Makefile, @scope/pkg) become chips only once the project shows they exist.
  const said = [...s.view.chat.messages.filter((x) => x.role === "user").map((x) => x.text), ...act.earlier.items.filter((x) => x.role === "user").map((x) => x.text), ...out.pending.map((p) => p.text)];
  const known = useKnownPaths(root?.id, said.flatMap(mentionCandidates), changes.entries.flatMap((e) => e.files.map((f) => f.path)));

  if (s.load.state === "loading" || (s.load.state === "ready" && !s.manager)) return <ConnectingSkeleton />;
  if (s.load.state === "not-found" || s.load.state === "outside") return <Gone root={root} />;
  if (s.load.state === "host-down") return <HostDownCard cause={s.load.cause} stoppedByOwner={s.load.stoppedByOwner} canStart={!readOnly} onStarted={s.reload} />;
  if (s.load.state === "error") return <ProblemCard problem="other" detail={s.load.message} onRetry={s.reload} />;
  const m = s.manager!;
  const { chat } = s.view;
  const sending = out.pending.some((x) => !x.error && !(x.uuid && chat.messages.some((msg) => msg.id === x.uuid)));
  const empty = isEmptyChat(s.view, act.earlier, m.transcriptPath !== null, out.pending.length);
  const crashed = m.status === "exited" && !!m.exit && CRASH_REASONS.includes(m.exit.reason);
  const working = !crashed && (chat.turn === "running" || sending); // a dead child answers nothing: no stuck Working/Stop
  const startup = crashed && m.exit?.reason === "startup-failed" ? classifyProblem(m.exit.problem) : null;
  const usage = usageNote(chat.rateLimit);
  const paused = pausedNote(m, sending);
  // An approval with its own card in the chat is answered there; the pinned and answered copies would only repeat it.
  const inChat = approvalIdsInChat(chat.messages.map((x) => x.text));
  const cards = { approvals: s.approvals.filter((x) => !inChat.has(x.id)), requests, deviceNames, readOnly };
  const team = teamData.divisions && teamOf(m.agent, teamData.divisions.items);
  const pool = teamData.divisions?.pool ?? [];
  const speaker = speakerOf(team);
  // The live strip and the faces read the last reply: its hand-offs, their workers, and how the turn ended.
  const lastReply = repliesOf(chat.messages).at(-1);
  const lastCalls = lastReply ? callsOf(lastReply, chat) : [];
  const turnWorkers = workersOf(lastCalls, s.view.workerViews);
  const activity = activityOf(working, s.view.workerViews, turnWorkers, pool, s.view.workers);
  // A background command (a full test run) keeps the chat live too: the strip names it, so a spinner never spins without a reason.
  const shells = liveShells(s.view.shells, Date.now());
  const live = working || workingNow(s.view.workerViews).length > 0 || shells.length > 0;
  const idleShell = shells.length > 0 && !working && activity.bots.length === 0;
  const totals = lastReply ? totalsOf(s.view.footers, lastReply.ids) : {};
  const outcome = outcomeOf(totals, stopped, !!lastReply && lastReply.ids.some((x) => chat.messages.find((msg) => msg.id === x)?.error));
  const summary = team && totals.ms !== undefined ? summaryOf(botNamesOf(lastCalls).length, spanOf(totals.ms, turnWorkers), totals.costUsd) : undefined;
  const ask = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1, prefix: true }));
  const crew: Crew = {
    speaker, pool, roster: team?.roster.filter((n) => !pool.find((p) => p.name === n)?.disabled) ?? [], model: meta.model ?? m.model ?? undefined, mood: live ? (idleShell ? "waiting" : activity.mood) : outcome ?? undefined,
    entries: changes.entries, spend: teamData.spend, known, onOpenFile, onOpenChanges, onAsk: team ? ask : undefined, hidePaths,
    workers: s.view.workerViews, groups: s.view.workers, onOpenWorker: setOpenWorker, card: board.board?.card ?? null,
    logFor: (w) => (files.includes(w) && sid ? { managerId: sid, terminal: true } : { managerId: id, terminal: false }),
  };
  const panelWorker = findWorker(openWorker, s.view.workerViews);
  const changeMode = (next: Parameters<typeof setPermissionMode>[1]) => {
    setModeError(null);
    setPermissionMode(id, next).then((r) => { setMode(next); setModeNote(r.applied === "next-start" ? "Applies at next start." : null); }, (e: unknown) => setModeError(whyOf(e)));
  };
  const after = (
    <>
      {!startup && systemRows(m, crashMaxOf(m), chat.messages.flatMap((x) => (x.system ? [x.system] : []))).map((r) => <SystemRow key={r.key} text={r.text} />)}
      <AnsweredCards {...cards} />
    </>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <LiveAnnouncer name={speaker.nickname} signal={{ live, waiting: activity.mood === "waiting" ? activity.bots.length : 0, outcome }} />
      <HeaderSlot>
        {team && <TeamBadge team={team} speaker={speaker} bots={botsOf(team, pool, s.view.workerViews, teamData.spend)} managerId={id} workers={s.view.workerViews} readOnly={readOnly} onWorkers={s.setWorkers} hidePaths={hidePaths} onOpenWorker={setOpenWorker} onJump={jumpToDelegation} />}
        <IconButton label="Work board" aria-pressed={boardOpen} onClick={() => { setOpenWorker(null); setBoardOpen((o) => !o); }}><ListChecks aria-hidden /></IconButton>
        <ContextMeter usedPct={chat.contextPct} costUsd={chat.costUsd} />
      </HeaderSlot>
      {boardOpen && <WorkBoard board={board.board} loading={board.loading} error={board.error} onClose={() => setBoardOpen(false)} shells={shellInfos} onOpenShell={setOpenShell} />}
      <ShellDrawer taskId={openShell} shells={shellInfos} managerId={id} readOnly={readOnly} onClose={() => setOpenShell(null)} />
      {panelWorker && <WorkerPanel managerId={files.includes(panelWorker) && sid ? sid : id} terminal={files.includes(panelWorker)} worker={panelWorker} workers={s.view.workerViews} groups={s.view.workers} pool={pool} hidePaths={hidePaths} readOnly={readOnly} onClose={() => setOpenWorker(null)} onOpenWorker={setOpenWorker} onWorkers={s.setWorkers} relayVia={speaker.nickname} />}
      {m.lastError && <div className={`${COLUMN} pt-2`}><p role={m.lastError.retrying ? "status" : "alert"} className={m.lastError.retrying ? "text-sm text-muted-foreground" : "text-sm text-tone-danger-fg"}>{m.lastError.retrying ? "Switching connection…" : errorLine(m.lastError)}{m.conn?.name && !m.lastError.retrying ? ` (connection ${m.conn.name})` : ""}</p></div>}
      {s.reconnecting && <div className={`${COLUMN} pt-2`}><ReconnectingStrip /></div>}
      <ScrollPane scroll={scroll} className="overscroll-contain">
        <div className={`${COLUMN} py-6`}>
          {empty ? (!startup && <div className="flex flex-col gap-5 pt-[12vh]"><Greeting /><Starters onPick={(text) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))} /></div>)
            : <ChatThread crew={crew} sys={{ approvals: s.approvals, deviceNames, readOnly }} connection={m.conn?.name} running={!crashed && chat.turn === "running"} footer={(uuid) => <ChangesPill entry={changes.byTurn(uuid)} onOpen={onOpenChanges} />} view={s.view} earlier={act.earlier} onLoadEarlier={act.actions.loadEarlier} hasTranscript={m.transcriptPath !== null} pending={out.pending} onDismissPending={out.dismiss} after={after} onRetry={readOnly || m.status === "exited" ? undefined : (t) => { setStopped(false); out.send(t); }} />}
          {startup && <ProblemCard readOnly={readOnly} problem={startup} detail={m.exit?.detail ?? "Claude could not start."} onRetry={() => act.actions.recover("resume")} onSignIn={onSignIn && (() => onSignIn(() => act.actions.recover("resume")))} />}
        </div>
      </ScrollPane>
      <div className="pb-[env(safe-area-inset-bottom)]">
        <div className={`${COLUMN} flex flex-col gap-2 pt-2 pb-6`}>
          <HealthStrip health={startup ? s.health.filter((h) => h.code !== "startup-failed") : s.health} readOnly={readOnly} busy={act.busy === "recover" || act.busy === "checkpoint"} handlers={act.actions} />
          {crashed && !startup && <CrashedStrip onResume={() => act.actions.recover("resume")} busy={act.busy === "recover"} readOnly={readOnly} />}
          {m.status === "exited" && !crashed && !readOnly && <Strip tone="info" icon={CircleAlert} action={<Button size="sm" variant="outline" disabled={act.busy === "recover"} onClick={() => act.actions.recover("resume")}>Resume chat</Button>}>This chat is stopped.</Strip>}
          {paused && <Strip tone="info" icon={Pause}>{paused}</Strip>}
          {modeNote && <Strip tone="info" icon={CircleAlert}>{modeNote}</Strip>}
          {usage && <UsageStrip text={usage} />}
          {(act.error || modeError) && <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={() => { act.clearError(); setModeError(null); }}>Dismiss</Button>}>{act.error ?? modeError}</Strip>}
          <PinnedCards {...cards} planId={planMessageId(chat.messages)} />
          {team && <ActivityStrip speaker={speaker} live={live} mood={idleShell ? "waiting" : activity.mood} label={idleShell ? "Waiting on a background command" : activity.label} shells={shells} shellInfos={shellInfos} onOpenShell={setOpenShell} bots={withAnchors(activity.bots, earlierCalls(act.earlier.items, s.view.workerViews)).map((b) => (b.task ? { ...b, task: taskText(b.task, hidePaths) } : b))} summary={summary} outcome={outcome} onOpenWorker={setOpenWorker} />}
          {readOnly && <ApprovalReadOnlyHint />}
          <WorkspaceComposer
            onSend={(t, images) => { setStopped(false); scroll.follow(); out.send(t, images); }}
            onSendNow={(t, images) => { setStopped(false); scroll.follow(); out.send(t, images, true); }}
            working={working}
            onStop={() => { setStopped(true); act.actions.interrupt(); }}
            onNewChat={() => { location.hash = workspaceHref(root?.id); }}
            meta={meta}
            attach={attach}
            fill={fill}
            insert={insert}
            placeholder={`Reply to ${speaker.nickname}…`}
            sendLabel={team ? SEND_TO_TEAM : undefined}
            onBrowse={onBrowse}
            blockedReason={readOnly ? "This dashboard is read-only, so messages cannot be sent here." : m.status === "exited" && !startup ? "This chat is stopped. Resume it to continue." : undefined}
            chips={<>{!team && <AgentChip value={agentKeyOf(m, divisions)} cwd={m.cwd} confirm onPick={(k: AgentKey) => { location.hash = workspaceHref(root?.id, undefined, { agent: k }); }} />}<ModelChip model={m.model} busy={smart.modelBusy} onPick={(pick) => { smart.onModel(pick); if (root) rememberModel(root.id, pick); }} /><ModeChip mode={mode ?? meta.permissionMode} onPick={changeMode} /></>}
          />
        </div>
      </div>
    </div>
  );
}
