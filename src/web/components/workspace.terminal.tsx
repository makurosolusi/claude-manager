import { useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { TerminalCard } from "@/components/handoff.card.tsx";
import type { WorkerView } from "../../host/workers.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { TranscriptPage } from "../../managers/transcript.read.ts";
import type { Earlier } from "@/components/manager.session.actions.tsx";
import { ScrollPane } from "@/components/scroll.pane.tsx";
import { useStickToEnd } from "@/lib/stick.bottom.use.ts";
import { emptyView } from "@/components/manager.session.model.tsx";
import { ChatThread } from "@/components/workspace.chat.tsx";
import { WorkerPanel } from "@/components/workspace.worker.panel.tsx";
import { ActivityStrip } from "@/components/workspace.activity.tsx";
import { ConnectingSkeleton, ProblemCard, Strip } from "@/components/workspace.states.tsx";
import { getJsonWithToken } from "@/lib/workspace.files.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { CLAUDE_SPEAKER } from "@/lib/workspace.persona.ts";
import { workingNow } from "@/lib/workspace.team.ts";
import { activityOf } from "@/lib/workspace.turn.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";
import { findWorker } from "@/lib/workspace.workers.ts";
import { words } from "../../lang/lang.ts";

// Read-only live view of a Claude Code session the owner runs in his own terminal: the transcript with the usual chat
// components (latest page first, "Load earlier" above), worker cards inline where each Agent call happened, running
// workers in the live strip, and a worker's panel. No composer and no Stop: replies and stops happen in that terminal.
// Refreshed when the recents poll sees the session move (`rev`), never by a poll of its own.

const SAY = words(
  {
    note: "This session runs in a terminal. You can watch it here; reply or stop it in that terminal.",
    session: (id: string, why: string) => `terminal session ${id}: ${why}`,
    earlier: (why: string) => `Could not load earlier messages: ${why}`,
    waiting: "It is waiting for you in the terminal (a permission or a question).",
  },
  {
    note: "Sesi ini berjalan di terminal. Di sini hanya bisa dipantau; balas atau hentikan di terminal itu.",
    session: (id, why) => `sesi terminal ${id}: ${why}`,
    earlier: (why) => `Gagal memuat pesan sebelumnya: ${why}`,
    waiting: "Sesi ini menunggu Anda di terminal (izin atau pertanyaan).",
  },
);

export const terminalPath = (sessionId: string) => `/api/managers/${encodeURIComponent(sessionId)}/terminal`;
type View = { page: TranscriptPage; workers: WorkerView[] };
type Load = { state: "loading" } | { state: "ready"; workers: WorkerView[] } | { state: "error"; message: string };

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What the poll knows changes the view: a new line, a worker starting or ending, the status. */
export const terminalRev = (s: Pick<OutsideSession, "lastTs" | "workers" | "status"> | undefined): string => (s ? `${s.lastTs ?? ""}:${s.workers}:${s.status}` : "");

export function TerminalChat({ sessionId, session }: { sessionId: string; session: Pick<OutsideSession, "lastTs" | "workers" | "status"> & Partial<Pick<OutsideSession, "continueOptions">> | undefined }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [earlier, setEarlier] = useState<Earlier>({ items: [], before: undefined, loading: false, error: null });
  const [openWorker, setOpenWorker] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const hidePaths = usePrivacy();
  const scroll = useStickToEnd();
  const rev = terminalRev(session);
  useEffect(() => {
    let live = true;
    getJsonWithToken<View>(terminalPath(sessionId)).then(
      (v) => {
        if (!live) return;
        setLoad({ state: "ready", workers: v.workers });
        // The newest page replaces what was shown; pages the owner loaded above it stay.
        setEarlier((e) => {
          const ids = new Set(v.page.items.map((x) => x.id));
          const cut = e.items.findIndex((x) => ids.has(x.id));
          const older = cut > 0 ? e.items.slice(0, cut) : [];
          return { items: [...older, ...v.page.items], before: older.length ? e.before : v.page.before, loading: false, error: null };
        });
      },
      (e: unknown) => { if (live) setLoad({ state: "error", message: SAY().session(sessionId, why(e)) }); },
    );
    return () => { live = false; };
  }, [sessionId, rev, tick]);

  const loadEarlier = () => {
    if (earlier.before === null || earlier.before === undefined || earlier.loading) return;
    setEarlier((e) => ({ ...e, loading: true, error: null }));
    getJsonWithToken<View>(terminalPath(sessionId), { before: String(earlier.before) }).then(
      (v) => setEarlier((e) => ({ items: [...v.page.items.filter((m) => !e.items.some((x) => x.id === m.id)), ...e.items], before: v.page.before, loading: false, error: null })),
      (err: unknown) => setEarlier((e) => ({ ...e, loading: false, error: SAY().earlier(why(err)) })),
    );
  };

  if (load.state === "loading") return <ConnectingSkeleton />;
  if (load.state === "error") return <ProblemCard problem="other" detail={load.message} onRetry={() => { setLoad({ state: "loading" }); setTick((n) => n + 1); }} />;
  const workers = load.workers;
  const running = session?.status === "busy";
  const panelWorker = findWorker(openWorker, workers);
  // Only running workers sit above the note; finished ones stay as their cards in the transcript.
  const activity = activityOf(running, workers, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {panelWorker && <WorkerPanel managerId={sessionId} worker={panelWorker} workers={workers} groups={[]} hidePaths={hidePaths} readOnly terminal onClose={() => setOpenWorker(null)} onOpenWorker={setOpenWorker} relayVia={CLAUDE_SPEAKER.nickname} />}
      <ScrollPane scroll={scroll} className="overscroll-contain">
        <div className={`${CHAT_COLUMN} py-6`}>
          <ChatThread view={{ ...emptyView(), workerViews: workers }} earlier={earlier} onLoadEarlier={loadEarlier} hasTranscript pending={[]} onDismissPending={() => {}} running={running}
            crew={{ speaker: CLAUDE_SPEAKER, workers, groups: [], hidePaths, onOpenWorker: setOpenWorker, logFor: () => ({ managerId: sessionId, terminal: true }) }} />
        </div>
      </ScrollPane>
      <div className="pb-[env(safe-area-inset-bottom)]">
        <div className={`${CHAT_COLUMN} flex flex-col gap-2 pt-2 pb-6`}>
          <ActivityStrip speaker={CLAUDE_SPEAKER} live={workingNow(workers).length > 0} mood={activity.mood} label={activity.label} bots={activity.bots} onOpenWorker={setOpenWorker} listed={activity.bots.length > 0} />
          {session?.status === "waiting" && <Strip tone="warning" icon={CircleAlert}>{SAY().waiting}</Strip>}
          <TerminalCard sessionId={sessionId} session={session} note={SAY().note} />
        </div>
      </div>
    </div>
  );
}
