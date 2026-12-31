// What the Overview reads: every widget's card, and what the headline counts.
import { useContext } from "react";
import type { Board } from "../../board/board.types.ts";
import { RailVerdict } from "@/components/central.today.tsx";
import { needTaskIds } from "@/components/needs.row.tsx";
import { StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { useKeptBoard } from "@/components/workspace.dock.kept.ts";
import { nowCard, nowFacts, waitingBots, type RunData } from "@/components/workspace.dock.now.tsx";
import { useElsewhere } from "@/components/workspace.dock.elsewhere.tsx";
import { VideoBody } from "@/components/video.widget.tsx";
import { SITES } from "@/lib/break.site.ts";
import { useVideo } from "@/lib/video.widget.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { taskNumber } from "@/lib/tasks.smart.ts";
import { TASK_WORDS } from "@/lib/tasks.smart.words.ts";
import { WorkBody, workCount, workMeta, workSummary } from "@/components/workspace.dock.work.tsx";
import { browserCard, HerePicture, useBrowserList } from "@/components/workspace.dock.browser.tsx";
import { useManagerNames } from "@/components/notes.author.tsx";
import { useComingCard } from "@/components/workspace.dock.coming.tsx";
import { useImagesCard, type ImagesData } from "@/components/workspace.dock.images.tsx";
import { useRequestsCard } from "@/components/workspace.dock.requests.tsx";
import { FIND_WORDS, useCardSearch } from "@/components/search.results.tsx";
import { useNotesCard } from "@/components/workspace.dock.notes.tsx";
import { useLearningCard } from "@/components/workspace.dock.learning.tsx";
import { usePeopleCard } from "@/components/workspace.dock.people.tsx";
import { useSinceCard } from "@/components/workspace.dock.since.tsx";
import { useTelegramCard } from "@/components/workspace.dock.telegram.tsx";
import { useNeedsCard } from "@/components/needs.list.tsx";
import type { TeamProps } from "@/components/workspace.team.tsx";
import { useFilesPrefs } from "@/lib/files.view.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { useNowHints } from "@/lib/workspace.now.hints.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { apiJson, FilesError } from "@/lib/workspace.files.ts";
import type { ShellInfo } from "@/lib/workspace.shells.ts";
import { words } from "../../lang/lang.ts";
import type { SessionData } from "@/lib/workspace.session.numbers.ts";

// The open card's code is downloaded when needed; only its closed line is in the first load.
const TerminalWidget = lazyPage("TerminalWidget", () => import("@/components/workspace.dock.terminal.tsx").then((m) => m.TerminalWidget), { quiet: true });
const TERMINAL_POLL_MS = 30_000;
const TERMINAL_SAY = words(
  { none: "No terminal yet", running: (n: number) => `${n} running`, ended: (n: number) => `${n} ended`, unread: "Not checked yet" },
  { none: "Belum ada terminal", running: (n) => `${n} berjalan`, ended: (n) => `${n} sudah berhenti`, unread: "Belum dicek" },
);

/** The project's shells for the Terminal card. A device that may not use terminals has none, which is no error. */
function useShellList(on: boolean, root: string | undefined) {
  const read = () => apiJson<{ items: ShellInfo[]; denied?: boolean }>("GET", `/api/workspace/shells?root=${encodeURIComponent(root!)}`)
    .catch((e: unknown) => { if (e instanceof FilesError && [403, 501].includes(e.status)) return { items: [], denied: true }; throw e; });
  return useDockRead(read, { on: on && !!root, ms: TERMINAL_POLL_MS, name: "card:terminal", key: root ?? "" });
}

/** The Terminal card: how many run while closed; open, the last lines of one. */
function useTerminalCard(on: boolean, root: string | undefined, onLeave?: () => void): CardView {
  const list = useShellList(on, root);
  const t = TERMINAL_SAY();
  const items = root ? list.data?.items : [];
  const running = items?.filter((i) => i.state === "running").length ?? 0;
  return {
    facts: { content: !!items?.length, still: true, loading: on && !items && !list.fail, fail: list.fail, okAt: list.okAt },
    meta: !items?.length ? t.none : running ? t.running(running) : t.ended(items.length),
    unread: t.unread,
    body: <TerminalWidget root={root} list={list} onLeave={onLeave} />,
  };
}

/** The same card in the large layer, which reads its own list. */
export function TerminalPanel({ root, onLeave }: { root?: string; onLeave?: () => void }) {
  return <TerminalWidget root={root} list={useShellList(true, root)} onLeave={onLeave} />;
}

/** What the dock shows:the team (a plain Claude chat has none), what runs, the session's numbers and the Work board's summary. */
export interface DockData {
  team?: TeamProps;
  run: RunData;
  session: SessionData;
  board: Board | null;
  onOpenBoard: () => void;
  /** Runs before a link in the Needs you card leads into a chat: the drawer steps aside. */
  onLeave?: () => void;
  files?: ImagesData;
  /** The project folder of this chat: whose notes count as written "here", and whose requests show. */ root?: string;
  hidePaths?: boolean;
  /** Opens the message box after Your requests pointed at one. */ onAsk?: () => void;
}

/** Every widget as the column sees it; one that is `off` (hidden by the owner) reads nothing. `picture`: Working now shows this chat's browser. */
export function useCards(data: DockData, off: (id: DockCardId) => boolean, docked: boolean, picture: boolean) {
  const { team, run, board, onOpenBoard, files } = data;
  const prefs = useFilesPrefs();
  const work = board && workSummary(board);
  // Until the board is read, this chat's last one is shown: to look at only, nothing starts from it.
  const { board: plan, keptAt } = useKeptBoard(run.managerId, board);
  const planned = plan && workSummary(plan);
  const lookOnly = run.readOnly || !board;
  const needs = useNeedsCard({ chat: run.managerId, onLeave: data.onLeave });
  const coming = useComingCard(!off("coming"));
  const video = useVideo();
  const workSearch = useCardSearch(FIND_WORDS().tasks);
  const requestsSearch = useCardSearch(FIND_WORDS().requests);
  // One list and one live socket for the Browser tile and Working now's picture.
  const browsers = useBrowserList(!off("browser"));
  const others = useElsewhere(!off("now"), run.managerId);
  // What "Needs you" lists, here or in Central's rail: the request rows leave those buttons to it.
  const inRail = useContext(RailVerdict);
  const needItems = useNeeds().view?.items ?? [];
  const listed = inRail || !off("needs") ? new Map(needItems.flatMap((i) => needTaskIds(i).map((id) => [id, i.key] as const))) : undefined;
  // Read also while the card is hidden: the headline names the requests ready for his check.
  const requests = useRequestsCard(true,board?.journeys, { project: data.root, hidePaths: data.hidePaths, readOnly: run.readOnly === true, onAsk: data.onAsk, listed }, requestsSearch, plan?.journeys);
  // No board yet: the chat page does not say why, the read beside it, of the same server, does.
  const boardFail = board ? null : requests.facts.fail;
  const cards: Record<DockCardId, CardView> = {
    video: { facts: { content: !!video.site, still: true }, meta: video.site ? SITES[video.site].name : "", body: <VideoBody video={video} /> },
    // Work in progress is news also while the chat runs: Working now says who, this says which tasks.
    work: {
      facts: { content: !!planned && planned.waiting + planned.doing.length > 0, unread: !board, loading: !planned && !boardFail, fail: boardFail, okAt: keptAt }, count: workCount(plan), meta: workMeta(plan), tool: plan?.steps.length ? workSearch.button : undefined,
      body: (
        <>
          {keptAt !== null && <StaleNote what={TASK_WORDS().list} facts={{ fail: boardFail, okAt: keptAt }} onRetry={() => requests.retry?.()} />}
          <WorkBody search={workSearch} board={plan} onOpenBoard={onOpenBoard} onAsk={lookOnly ? undefined : data.onAsk} readOnly={lookOnly} />
        </>
      ),
    },
    requests,
    needs,
    since: useSinceCard(!off("since"), run.readOnly === true),
    now: nowCard({ ...run, hints: useNowHints(!off("now") && run.bots.length > 0, run.managerId) }, team, others, picture && !off("browser") ? <HerePicture list={browsers} chat={run.managerId} /> : undefined),
    terminal: useTerminalCard(!off("terminal"), files?.root, data.onLeave),
    coming,
    people:usePeopleCard(!off("people")),
    browser: browserCard(browsers, run.managerId, useManagerNames(), !off("browser")),
    files: useImagesCard(!off("files"), files, prefs, !docked),
    notes: useNotesCard(!off("notes"), { chat: run.managerId, root: data.root }),
    telegram: useTelegramCard(!off("telegram")),
    learning: useLearningCard(!off("learning")),
  };
  const waits = waitingBots(team);
  // A stuck task Needs you already asks about is not counted again.
  const asked = new Set(needItems.map((i) => i.taskId));
  const stuck = work?.stuck.filter((s) => !asked.has(taskNumber(s.id) ?? -1)).length ?? 0;
  return {
    cards, prefs, brief: needs.brief, due: coming.due, reminders: coming.reminders, stuck, ready: requests.ready,
    working: nowFacts(run, waits).working,
    /** How many wait for him as Working now sees it, here and in other chats. */
    waiting: nowFacts(run, waits).waiting + others.filter((r) => r.waits).length,
  };
}
