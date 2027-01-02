import { CircleAlert, X } from "lucide-react";
import { TAP } from "@/components/card.actions.tsx";
import { cn } from "@/lib/cn.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { useRef, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { words } from "../../lang/lang.ts";
import { slimLabel } from "@/components/activity.team.compact.tsx";
import { ShellDrawer } from "@/components/bgshell.drawer.tsx";
import { UndoDeleteToast } from "@/components/chat.attachments.delete.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { TurnErrorLine } from "@/components/turn.error.line.tsx";
import { errorPassed } from "@/lib/managers.status.ts";
import { WorkBoard } from "@/components/work.board.tsx";
import { ActiveBody } from "@/components/workspace.active.body.tsx";
import { AddressCard } from "@/components/workspace.address.card.tsx";
import { chatFacts, useActiveData } from "@/components/workspace.active.data.tsx";
import { ActiveFoot } from "@/components/workspace.active.foot.tsx";
import { ActiveHeaderActions } from "@/components/workspace.active.header.tsx";
import { ActivityStrip, jumpToDelegation } from "@/components/workspace.activity.tsx";
import type { ComposerInsert } from "@/components/workspace.composer.tsx";
import { ChatDock } from "@/components/workspace.dock.frame.tsx";
import { CardJourneys } from "@/components/workspace.journey.incard.tsx";
import { Appear } from "@/components/workspace.journey.presence.tsx";
import { JourneyCard } from "@/components/workspace.journey.tsx";
import { LeftToast } from "@/components/workspace.next.chat.tsx";
import type { SignInGate } from "@/components/workspace.signin.tsx";
import { ConnectingSkeleton, Gone, HostDownCard, LiveAnnouncer, ProblemCard, ReconnectingStrip, Strip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { WorkerPanel } from "@/components/workspace.worker.panel.tsx";
import { stoppedByBudget } from "@/lib/budget.stop.ts";
import { CHAT_KEYS_ATTR } from "@/lib/chat.keys.ts";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import { useLine } from "@/lib/line.ts";
import { useChatSign } from "@/lib/line.sign.ts";
import { madeFiles } from "@/lib/made.files.ts";
import { openers, replyMentions } from "@/lib/results.shown.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { CHAT_COLUMN, PHONE_GIVES } from "@/lib/workspace.layout.ts";
import { speakerName } from "@/lib/workspace.persona.ts";
import { orderJourneys } from "@/lib/workspace.journey.ts";
import { botsOf, earlierCalls, taskText, workingNow } from "@/lib/workspace.team.ts";
import { headTitle } from "@/lib/workspace.title.ts";
import { withAnchors } from "@/lib/workspace.turn.ts";

const SAY = words(
  { dismiss: "Dismiss this note", overview: "Overview", back: "Back to where you were", catching: "Catching up…", unread: "Could not read what is new. What you see may be out of date.", retry: "Try again" },
  { dismiss: "Tutup pesan ini", overview: "Overview", back: "Kembali ke tempat tadi", catching: "Mengejar yang baru…", unread: "Yang baru belum bisa dibaca. Yang Anda lihat mungkin sudah lama.", retry: "Coba lagi" },
);
const NOTE_BTN = "rounded-sm underline underline-offset-2 hover:text-foreground focus-ring max-sm:min-h-11 max-sm:min-w-11";

interface Props {
  id: string; root: WorkspaceRoot | undefined; divisions: { id: string; name: string }[]; changes: ChangesState; onOpenChanges: (entryId: string) => void;
  insert?: ComposerInsert; onBrowse?: () => void;
  /** Opens a project file in the editor (a mention chip, a file a bot touched). */
  onOpenFile?: (path: string) => void;
  /** Opens the sign-in sheet; `retry` runs once the sign-in finished. */
  onSignIn?: (retry: () => void) => void;
  signInGate?: SignInGate;
  /** Changes when the recents poll sees this chat's session move (its workers by heartbeat); re-reads the session-file workers. */
  filesRev?: string;
  /** Goes on in a new chat, by his click; offered under a message the app gave up sending. */
  onNext?: () => void;
}

/** While it is not known how the chat stands, the screen reader is told nothing new: not that a turn which may still run has finished. */
function HeldAnnouncer({ held, name, signal }: { held: boolean } & ComponentProps<typeof LiveAnnouncer>) {
  const known = useRef(signal);
  if (!held) known.current = signal;
  return <LiveAnnouncer name={name} signal={known.current} />;
}

/** What a jump to a message says, and the way back; the X at the end of the line closes it. */
export function LocateNote({ note, back, onClose }: { note: string | null; back: (() => void) | null; onClose: () => void }) {
  const t = SAY();
  return (
    <div className="flex min-w-0 items-center gap-3 text-sm text-muted-foreground">
      <p role="status" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 break-words">
        {note && <span className="min-w-0">{note}</span>}
        {back && <button type="button" onClick={back} className={NOTE_BTN}>{t.back}</button>}
      </p>
      <Button type="button" size="icon-xs" variant="ghost" className={cn(TAP, "shrink-0 text-muted-foreground")} aria-label={t.dismiss} title={t.dismiss} onClick={onClose}><X aria-hidden /></Button>
    </div>
  );
}

/** One live chat: its head, the conversation, the message box with what stands over it, and the Overview or a helper's view beside it. */
export function ActiveChat({ id, root, divisions, changes, onOpenChanges, insert, onBrowse, onSignIn, signInGate, onOpenFile: openFile, filesRev = "", onNext }: Props) {
  const { conversation: onOpenFile, card: openFromCard } = openers(id, openFile);
  const data = useActiveData({ id, root, changes, onOpenChanges, insert, onOpenFile, filesRev });
  const { s, act, meta, smart, hidePaths, readOnly, scroll, dock, board, shellInfos, setOpenShell, setOpenWorker, showWorker, panelWorker, locator, waiting } = data;
  const { lost } = useLine();
  const sign = useChatSign(s.reconnecting);
  if (s.load.state === "loading" || (s.load.state === "ready" && !s.manager)) return <>{sign && <div className={`${CHAT_COLUMN} pt-2`}><ReconnectingStrip /></div>}<ConnectingSkeleton /></>;
  if (s.load.state === "not-found" || s.load.state === "outside") return <Gone root={root} />;
  if (s.load.state === "host-down") return <HostDownCard cause={s.load.cause} stoppedByOwner={s.load.stoppedByOwner} canStart={!readOnly} onStarted={s.reload} />;
  if (s.load.state === "error") return <ProblemCard problem="other" detail={s.load.message} passing={s.load.passing} onRetry={s.reload} />;
  const m = s.manager!;
  const facts = chatFacts(data, m, changes, { onOpenChanges, onOpenFile });
  const { team, pool, speaker, activity, live, strip, crew } = facts;
  const { chat, workerViews } = s.view;
  const place = dock.docked ? "side" as const : "sheet" as const;
  /** Leaves the drawer before something else on the page is shown. */
  const leave = () => { if (dock.drawerOpen) dock.close(); };
  const readFailed = s.problem !== null;
  const dockData = {
    team: team ? { team, bots: botsOf(team, pool, workerViews, data.teamData.spend), managerId: id, workers: workerViews, readFailed, readOnly, onWorkers: s.setWorkers, hidePaths, onOpenWorker: showWorker, onJump: jumpToDelegation } : undefined,
    root: m.cwd, // the chat's own folder: a link without `root` leaves the page on another project
    hidePaths,
    // The drawer is modal: it closes before the message box can take the focus.
    onAsk: () => { if (dock.drawerOpen) flushSync(dock.close); data.fold.write(); },
    run: { topics: board.board?.topics, speaker, live,waiting: waiting > 0, unread: workerViews === null, readFailed, mood: facts.runMood, label: facts.runLabel, shells: facts.shells, shellInfos, ended: facts.endedShells, managerId: id, readOnly, onOpenShell: setOpenShell, onOpenWorker: showWorker, bots: withAnchors(activity.bots, earlierCalls(act.earlier.items, workerViews)).map((b) => (b.task ? { ...b, task: taskText(b.task, hidePaths) } : b)) },
    session: { model: crew.model, requested: meta.model ?? m.model ?? undefined, usedPct: chat.contextPct, costUsd: chat.costUsd, today: smart.today },
    board: board.board, onOpenBoard: dock.openBoard, onLeave: leave,
    files: { managerId: id, refresh: `${chat.messages.length}:${Object.values(chat.tools).filter((t) => t.images).length}`, onLocate: (t: LocateTarget) => { leave(); locator.locate(t); },
      made: madeFiles(changes.entries, id), onOpenFile: (path: string) => { leave(); openFromCard?.(path); }, root: root?.id,
      replies: replyMentions([...act.earlier.items, ...chat.messages]), said: new Map([...act.earlier.items, ...chat.messages].flatMap((x) => (x.role === "user" ? [[x.id, x.text] as const] : []))) },
  };
  // The chat stays on the page; a read that failed is said above it. A host that is down has its own bar over the message box.
  const { catching, host } = data;
  const failed = s.problem?.state === "error" ? { why: s.problem.message, retry: s.reload }
    : s.problem?.state === "host-down" && host === "up" ? { why: s.problem.cause, retry: s.reload }
      : catching.error ? { why: catching.error, retry: catching.retry } : null;
  const catchingUp = catching.slow && !failed && !s.problem && !s.reconnecting && !lost && host === "up";
  const sideView = panelWorker
    ? <WorkerPanel place={place} {...data.logFor(panelWorker)} worker={panelWorker} workers={workerViews} groups={s.view.workers} pool={pool} hidePaths={hidePaths} readOnly={readOnly} onClose={() => setOpenWorker(null)} onOpenWorker={setOpenWorker} onWorkers={s.setWorkers} relayVia={speakerName(speaker)} />
    : dock.board && <WorkBoard place={place} board={board.board} loading={board.loading} error={board.error} onClose={() => dock.setBoard(false)} shells={shellInfos} onOpenShell={setOpenShell} onAsk={readOnly ? undefined : dockData.onAsk} />;
  return (
    <div ref={dock.layoutRef} className="flex min-h-0 flex-1">
      <div {...{ [CHAT_KEYS_ATTR]: "" }} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <HeldAnnouncer held={data.catching.checking === "stale"} name={speakerName(speaker)} signal={{ live, waiting: activity.mood === "waiting" ? activity.bots.length : 0, outcome: facts.outcome }} />
        <ActiveHeaderActions dock={dock} live={live} title={facts.central ? null : taskText(headTitle(m, board.board?.journeys) ?? "", hidePaths) || null} />
        <ShellDrawer taskId={data.openShell} shells={shellInfos} managerId={id} readOnly={readOnly} onClose={() => setOpenShell(null)} />
        {/* Always mounted: whatever comes or goes above the chat, the text being read keeps its place. */}
        <div ref={scroll.aboveRef} className={PHONE_GIVES}>
          <Appear>{m.lastError && !errorPassed(m) && !(stoppedByBudget(m) && m.lastError.class === "interrupted") && !(m.continuedIn && m.lastError.class === "context") && <div className={`${CHAT_COLUMN} pt-2`}><TurnErrorLine error={m.lastError} conn={m.conn?.name} onNext={readOnly ? undefined : onNext} /></div>}</Appear>
          <Appear>{sign &&<div className={`${CHAT_COLUMN} pt-2`}><ReconnectingStrip /></div>}</Appear>
          <Appear>{failed && <div className={`${CHAT_COLUMN} pt-2`}><Strip tone="warning" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={failed.retry} className="max-sm:min-h-11">{SAY().retry}</Button>}><span title={failed.why}>{SAY().unread}</span></Strip></div>}</Appear>
          <Appear>{(locator.note || locator.back) && <div className={`${CHAT_COLUMN} pt-2`}><LocateNote note={locator.note} back={locator.back} onClose={locator.clearNote} /></div>}</Appear>
          {/* The board is read after the chat is drawn: what it first says was already so, and does not move in. */}
          <Appear ready={board.board !== null}>{!facts.empty && !facts.startup && orderJourneys(board.board?.journeys).length > 0 && <div className={`${CHAT_COLUMN} pt-2 pb-1`}><JourneyCard key={id} chatId={id} journeys={board.board!.journeys} topics={board.board!.topics} hidePaths={hidePaths} onAnswer={data.fold.write} onAsk={data.fold.write} onShown={data.setCardShown}
            team={facts.joined ? { word: slimLabel(workingNow(workerViews).length, live), node: <ActivityStrip {...strip!} /> } : undefined} /></div>}</Appear>
        </div>
        {/* No height of its own: it lies over the chat, so no row moves when it comes or goes. */}
        <div className="relative z-10 h-0">
          {catchingUp && <p role="status" className="absolute top-1 left-1/2 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full bg-card px-3 py-1 text-xs text-muted-foreground shadow-md"><ActMark act="look" size={12} className="text-current" />{SAY().catching}</p>}
        </div>
        <CardJourneys chat={id} journeys={board.board?.journeys} team={facts.joined && <ActivityStrip {...strip!} />}>
          <ActiveBody manager={m} data={data} facts={facts} onSignIn={onSignIn} over={place === "sheet" && sideView} />
        </CardJourneys>
        {!readOnly && <AddressCard key={id} chat={id} waiting={waiting > 0} answers={chat.messages.filter((x) => x.role === "assistant").length} />}
        <ActiveFoot id={id} root={root} divisions={divisions} manager={m} data={data} facts={facts} insert={insert} onBrowse={onBrowse} signInGate={signInGate} onWrite={dockData.onAsk} />
      </div>
      {place === "side" && sideView}
      {data.overviewShown && <ChatDock docked {...dockData} focus={dock.focus} onFocused={dock.focused} />}
      <UndoDeleteToast />
      <LeftToast chat={id} />
      <SidePanel open={dock.drawerOpen} title={SAY().overview} onClose={dock.close}><div className="min-h-0 flex-1 overflow-y-auto"><ChatDock docked={false} {...dockData} focus={dock.focus} onFocused={dock.focused} /></div></SidePanel>
    </div>
  );
}
