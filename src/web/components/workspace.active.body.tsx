import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { TopicTag } from "@/components/topic.tag.tsx";
import { takeEscape } from "@/lib/escape.ts";
import { HoverCards } from "@/components/hover.cards.tsx";
import { focusTopic, useTopicFocus } from "@/lib/topic.focus.ts";
import { words } from "../../lang/lang.ts";
import { useLang } from "@/lib/lang.use.ts";
import { restartWords } from "@/lib/host.words.ts";
import { StoppedLine } from "@/components/answer.parts.tsx";
import { AnsweredCards } from "@/components/manager.session.cards.tsx";
import { crashMaxOf, systemRows } from "@/components/manager.session.model.tsx";
import type { SessionData } from "@/components/manager.session.state.tsx";
import { ScrollPane } from "@/components/scroll.pane.tsx";
import type { ActiveData, ChatFacts } from "@/components/workspace.active.data.tsx";
import { JumpToEnd } from "@/components/workspace.answer.scroll.tsx";
import { ChatThread } from "@/components/workspace.chat.tsx";
import { Greeting, Starters } from "@/components/workspace.empty.tsx";
import { GoesOnFrom, GoesOnIn } from "@/components/workspace.next.chat.tsx";
import { ProblemCard } from "@/components/workspace.states.tsx";
import { QuickPastRow } from "@/components/quick.past.row.tsx";
import { useChatOrders } from "@/lib/quick.past.ts";
import { AtOnceRow } from "@/components/at.once.row.tsx";
import { lastSaidAt, stillTrue, useAtOnce } from "@/lib/at.once.ts";
import { speakerName } from "@/lib/workspace.persona.ts";
import { stoppedAsleep } from "@/lib/answer.facts.ts";
import { PathContext } from "@/lib/chat.paths.context.ts";
import { dropCarried } from "@/lib/chat.reply.ts";
import { useRequestCards } from "@/lib/request.cards.use.ts";
import { RequestOpenContext } from "@/lib/request.open.ts";
import { RequestStateContext } from "@/lib/request.state.ts";
import { CHAT_COLUMN, READING_LINES } from "@/lib/workspace.layout.ts";

const SAY = words(
  { noStart: "Claude could not start.", only: "Chat filtered:", all: "Show all" },
  { noStart: "Claude tidak bisa dimulai.", only: "Chat disaring:", all: "Tampilkan semua" },
);
const isRestartLine = (x: { system?: string; text: string }): boolean => !!x.system && x.text === "Host restarted";

interface Props {
  manager: NonNullable<SessionData["manager"]>;
  data: ActiveData;
  facts: ChatFacts;
  onSignIn?: (retry: () => void) => void;
  /** What lies over the conversation (a helper's view, the Work board on a narrow page). */
  over: ReactNode;
}

/** The conversation in its scroll box: the greeting of an empty chat, else the messages, and the card of a chat that could not start. */
export function ActiveBody({ manager: m, data: d, facts: f, onSignIn, over }: Props) {
  const { s, act, out, scroll, standing, readOnly, deviceNames, hidePaths, setFill, setStopped } = d;
  const { chat } = s.view;
  const recover = () => act.actions.recover("resume");
  /** Retry after an answer that changed files: the message waits in the box, in front of anything typed since. */
  const refill = (text: string) => setFill((p) => ({ text, n: (p?.n ?? 0) + 1, prefix: true, gap: "\n" }));
  const lang = useLang();
  const chosen = useTopicFocus(m.id);
  const focus = d.board.board?.topics?.find((t) => t.id === chosen);
  const showAll = () => focusTopic(m.id, null);
  const requests = useRequestCards(m.id, d.board, { project: m.cwd, hidePaths, readOnly });
  // Sending a message shows the whole chat again, and ends the offer to go back.
  const sends = useRef({ chat: m.id, keys: new Set(out.pending.map((p) => p.key)) });
  useEffect(() => {
    const before = sends.current;
    if (before.chat === m.id && out.pending.some((p) => !before.keys.has(p.key))) { showAll(); d.locator.clearNote(); }
    sends.current = { chat: m.id, keys: new Set(out.pending.map((p) => p.key)) };
  }, [m.id, out.pending]);
  useEffect(() => {
    if (!focus) return;
    const onKey = (e: KeyboardEvent) => { if (takeEscape(e)) showAll(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [m.id, focus?.id]);
  // The host's "Host restarted" line in the words of the strip; the same view object while there is none.
  const view = useMemo(() => (chat.messages.some(isRestartLine) ? { ...s.view, chat: { ...chat, messages: chat.messages.map((x) => (isRestartLine(x) ? { ...x, text: restartWords(x.text) } : x)) } } : s.view), [s.view, lang]);
  // A new list when `checking` changes: the thread redraws its kept rows by the list, and their cards must know.
  const sys = useMemo(() => ({ approvals: [...s.approvals], deviceNames, readOnly, checking: d.catching.checking }), [s.approvals, deviceNames, readOnly, d.catching.checking]);
  const after = (
    <>
      {stoppedAsleep(m, chat.messages, act.earlier.items) && <StoppedLine by="owner" />}
      <AnsweredCards {...f.cards} approvals={[]} />
    </>
  );
  const restarts = f.startup ? [] : systemRows(m, crashMaxOf(m), chat.messages.flatMap((x) => (x.system ? [x.system] : []))).map((r) => ({ ...r, text: restartWords(r.text) }));
  const orders = useChatOrders(m.id, m.transcriptPath !== null && act.earlier.before !== null, [...act.earlier.items, ...chat.messages], out.pending, f.turnRuns);
  const said = stillTrue(useAtOnce(m.id), { working: f.turnRuns, lastSaidAt: lastSaidAt([...act.earlier.items, ...chat.messages]) }).map((i) => ({ key: `atonce:${i.id}`, move: `atonce:${i.id}`, at: i.at, after: i.kind === "follow" ? undefined : i.after, node: <AtOnceRow text={i.text} speaker={f.crew.speaker} /> }));
  // Restart rows, voice orders and the at-once sentences share their places between the messages, so they go in one order of time.
  const between = [...restarts, ...said, ...orders.map((o) => ({ key: `voice:${o.page}:${o.turn}`, at: o.at, node: <QuickPastRow order={o} name={speakerName(f.crew.speaker)} /> }))]
    .sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  return (
    <PathContext.Provider value={d.paths}><RequestOpenContext.Provider value={requests.open}><RequestStateContext.Provider value={requests.states}>
      {/* On a phone a few lines of the conversation stay, however much stands around it. */}
      <div data-companion-clear="" className="relative flex min-h-0 flex-1 flex-col max-sm:min-h-16">
        {focus && (
          <div className={`${CHAT_COLUMN} flex items-center gap-2 py-1 text-xs text-muted-foreground`}>
            <p role="status" className="flex min-w-0 flex-1 items-center gap-1.5"><span className="shrink-0">{SAY().only}</span><TopicTag topic={focus} hidePaths={hidePaths} /></p>
            <button type="button" onClick={showAll} className="shrink-0 rounded-sm underline underline-offset-2 hover:text-foreground focus-ring max-sm:min-h-11">{SAY().all}</button>
          </div>
        )}
        <HoverCards data={{ session: m.sessionId ?? m.id, root: d.paths.root, hidePaths, cards: requests.cards, unreadSince: requests.unreadSince, workers: s.view.workerViews }}>
        <ScrollPane scroll={standing ? { ...scroll, atBottom: true } : scroll} className="overscroll-contain">
          <div className={`${CHAT_COLUMN} ${READING_LINES} pt-6 pb-[calc(1.5rem+var(--voice-room,0px))]`}>
            {!act.earlier.before && <GoesOnFrom from={m.continuedFrom} hidePaths={hidePaths} />}
            {f.empty && !orders.length ? (!f.startup && <div className="flex flex-col gap-5 pt-[max(12vh,10rem)] max-sm:pt-[26vh]"><Greeting /><Starters central={f.central} onPick={(text) => setFill((p) => ({ text, n: (p?.n ?? 0) + 1 }))} /></div>) : (
              <ChatThread
                chatId={readOnly ? undefined : m.id} view={view} topics={d.board.board?.topics} only={focus?.id} restarts={between} earlier={act.earlier} onLoadEarlier={act.actions.loadEarlier} hasTranscript={m.transcriptPath !== null} running={f.turnRuns} newAt={d.newAt}
                crew={f.crew} sys={sys} connection={m.conn?.name} fates={d.board.board?.fates} cards={requests.cards} unreadSince={requests.unreadSince} onGo={requests.go} onShowCard={(uuid) => void d.locator.locate({ kind: "user", uuid })} footer={d.changesOf} answered={f.cards.approvals.filter((x) => x.status !== "pending")} after={after}
                pending={out.pending} onDismissPending={out.dismiss} onEditPending={d.editPending} onTakeBack={f.canSend ? d.takeBack : undefined}
                onRetryPending={f.canSend ? (key) => { setStopped(false); dropCarried(m.id, out.pending.find((p) => p.key === key)?.text); out.retry(key); } : undefined}
                onRetry={f.canSend ? (t) => { setStopped(false); out.send(t); } : undefined} onRefill={refill}
                retryOff={d.catching.checking === "stale"} // his question may still be running
              />
            )}
            <GoesOnIn to={m.continuedIn} hidePaths={hidePaths} />
            {f.startup && <ProblemCard readOnly={readOnly} problem={f.startup} detail={m.exit?.detail ?? SAY().noStart} onRetry={recover} onSignIn={onSignIn && (() => onSignIn(recover))} />}
          </div>
        </ScrollPane>
        </HoverCards>
        {/* In place of ScrollPane's wordless arrow while the view stands on a new answer. */}
        {standing && <JumpToEnd onJump={scroll.jump} />}
        {over}
        {requests.sheet}
      </div>
    </RequestStateContext.Provider></RequestOpenContext.Provider></PathContext.Provider>
  );
}
