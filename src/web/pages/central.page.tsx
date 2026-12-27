import { useEffect, useRef, useState } from "react";
import { CircleAlert, Menu } from "lucide-react";
import { CentralSide } from "@/components/central.side.tsx";
import { CentralTodayLine, RailVerdict } from "@/components/central.today.tsx";
import { SHELL_MENU_EVENT } from "@/components/shell.drawer.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ActiveChat } from "@/components/workspace.active.tsx";
import { LazyChatDetails } from "@/components/workspace.chat.details.lazy.ts";
import { WorkspaceFrame } from "@/components/workspace.frame.tsx";
import { handOver } from "@/components/workspace.next.chat.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { SignInSheet } from "@/components/workspace.signin.tsx";
import { ConnectingSkeleton, HostDownCard, ProblemCard, Strip } from "@/components/workspace.states.tsx";
import { useWriteStatus, type WriteStatus } from "@/lib/agent.write.ts";
import { CENTRAL_NAME, centralOf, ensureCentral } from "@/lib/central.ts";
import { reloadCentralOverviews } from "@/lib/central.overview.ts";
import { useQuoteInsert, useSignIn } from "@/lib/chat.page.use.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { hashHref, parseHash, withParams } from "@/lib/hash.route.ts";
import { IdeasRoot } from "@/lib/ideas.use.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { useLine } from "@/lib/line.ts";
import { useManagerRows, useManagersFailed, type StoreRows } from "@/lib/managers.list.store.ts";
import { refreshNeeds, useNeeds } from "@/lib/needs.store.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { isPassing, useRetry } from "@/lib/read.retry.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { useNewChatAgent } from "@/lib/workspace.agent.use.ts";
import { useChanges } from "@/lib/workspace.changes.ts";
import { FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";
import { pickRoot, readLastChat, readLastRoot } from "@/lib/workspace.restore.ts";
import { useRoots, useWide } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    overview: "Overview", menu: "Menu", dismiss: "Dismiss",
    notStarted: "This dashboard is read-only and Central has not started yet. Open this page from a dashboard that can make changes.",
    nextFailed: (why: string) => `Could not go on in a new chat: ${why}`,
  },
  {
    overview: "Overview", menu: "Menu", dismiss: "Tutup",
    notStarted: "Dashboard ini hanya bisa dibaca dan Central belum berjalan. Buka halaman ini dari dashboard yang bisa membuat perubahan.",
    nextFailed: (why) => `Tidak bisa lanjut di chat baru: ${why}`,
  },
);

/** localStorage key of the overview's shown/hidden choice: its own, so hiding the Workspace chat list does not hide it. */
export const OVERVIEW_KEY = "cm-central-overview";

/**
 * Central's one chat: the listed one, else it is found or started once. `chat` (the address) is brought to it, so a stale id leads to
 * today's Central. An id the host just answered with wins until the list has it.
 */
export function useCentralChat(rows: StoreRows, chat: string | undefined, status: WriteStatus, ensure: typeof ensureCentral = ensureCentral) {
  const [given, follow] = useState<string>();
  const [failure, setFailure] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const asked = useRef(false);
  const last = useRef<string>(undefined);
  const fresh = given && !rows?.some((m) => m.id === given) ? given : undefined;
  const unheard = useManagersFailed();
  const id = fresh ?? (rows ? centralOf(rows)?.id : undefined) ?? last.current;
  last.current = id;
  // A passing failure is asked again by itself; what stands on screen stays until that answer.
  const again = useRetry(() => { asked.current = false; setAttempt((n) => n + 1); });
  useEffect(() => {
    if (id) return again.done();
    if ((!rows && !unheard) || asked.current || status === "loading" || status === "read-only") return;
    asked.current = true;
    again.busy();
    ensure().then((m) => { again.done(); follow(m.id); }, (e: unknown) => { setFailure(e); again.failed(isPassing(e)); });
  }, [id, rows, unheard, status, attempt]);
  useEffect(() => {
    if (id && chat !== id) location.replace(withParams(parseHash(location.hash), { chat: id }));
  }, [id, chat]);
  const retry = () => { again.busy(); asked.current = false; setFailure(null); setAttempt((n) => n + 1); };
  return { id, failure: id ? null : failure, retry, follow };
}

/** What stands in the chat's place while there is no chat. */
export function CentralWaiting({ rows, failure, readOnly, onRetry }: { rows: StoreRows; failure: unknown; readOnly: boolean; onRetry: () => void }) {
  if (failure instanceof FilesError && failure.code === "host-down") {
    // The overview beside it reads again at once, not at its next round.
    const started = () => { onRetry(); void refreshNeeds(); reloadCentralOverviews(); };
    return <HostDownCard cause={whyFailed(failure)} canStart={!readOnly} onStarted={started} />;
  }
  if (failure) return <div className={`${CHAT_COLUMN} pt-4`}><ProblemCard problem="other" detail={whyFailed(failure)} onRetry={onRetry} /></div>;
  if (rows && readOnly) return <p role="status" className={`${CHAT_COLUMN} py-16 text-center text-sm text-muted-foreground`}>{SAY().notStarted}</p>;
  return <ConnectingSkeleton />;
}

/** The overview column (a drawer below 1024 px, which also holds the app's Menu button). */
function Overview(props: { readOnly: boolean; onNavigate: () => void; chat?: string; onShown: (shown: boolean) => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* The drawer's close button stands at the top right. */}
      <button type="button" onClick={() => dispatchEvent(new Event(SHELL_MENU_EVENT))} className="m-2 mr-14 flex min-h-11 flex-none items-center gap-2 rounded-md px-2 text-sm text-muted-foreground focus-ring hover:bg-accent lg:hidden"><Menu aria-hidden className="size-4 flex-none" />{SAY().menu}</button>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><CentralSide {...props} /></div>
    </div>
  );
}

/** `#/central?chat=<managerId>`: Central's chat with the overview of all projects beside it (#490, docs/plans/central-page.md). */
export function CentralPage({ params }: Pick<PageProps, "params">) {
  const { roots } = useRoots();
  // Central belongs to no project; the last used one gives its chat a folder for files and uploads.
  const root = pickRoot(roots, null, readLastRoot());
  const rows = useManagerRows();
  const { status } = useWriteStatus();
  const readOnly = status === "read-only";
  const { id, failure, retry, follow } = useCentralChat(rows, params.get("chat") ?? undefined, status);
  const [open, setOpen] = useState(false);
  const [insert] = useQuoteInsert();
  const { divisions } = useNewChatAgent(root?.id, null);
  const changes = useChanges(root?.id, !readOnly && !!root);
  const { auth, signIn, setSignIn, openSignIn, gate } = useSignIn(readOnly);
  const waiting = useNeeds().count;
  const wide = useWide();
  // Below 1024 px the rail is a drawer: the page says it in one line, and the Overview keeps its own headline.
  const [todayShown, setTodayShown] = useState(false);
  const [nextFailure, setNextFailure] = useState<string | null>(null);
  const { lost } = useLine();
  const live = rows?.find((m) => m.id === id);
  const [detailsOf, setDetailsOf] = useState<string | null>(null);
  const onNext = live && !readOnly && live.mode === "chat"
    ? () => { setNextFailure(null); handOver(live).then((next) => { refreshInbox(); follow(next); location.hash = hashHref("/central", { chat: next }); }, (e: unknown) => setNextFailure(SAY().nextFailed(whyOf(e)))); }
    : undefined;
  // The files panel is the Workspace's: a file link opens there, in the project whose folder this chat uses.
  const toFiles = (link: { file?: string; entry?: string }) => { if (root) location.hash = hashHref("/workspace", { root: root.id, chat: readLastChat(root.id), ...link }); };
  return (
    <WorkspaceFrame
      open={open}
      setOpen={setOpen}
      title={CENTRAL_NAME}
      chat={id ? { details: managerHash(id), onDetails: live && (() => setDetailsOf(id)), onNext } : undefined}
      newChatHref={workspaceHref(root?.id)}
      railAs={{ label: SAY().overview, key: OVERVIEW_KEY, count: waiting }}
      rail={(close) => <Overview readOnly={readOnly} onNavigate={close} chat={id} onShown={setTodayShown} />}
      away={lost && !id}
    >
      <h1 className="sr-only">{CENTRAL_NAME}</h1>
      {nextFailure && (
        <div className={`${CHAT_COLUMN} pt-2`}>
          <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={() => setNextFailure(null)}>{SAY().dismiss}</Button>}>{nextFailure}</Strip>
        </div>
      )}
      {!wide && !open && <CentralTodayLine chat={id} readOnly={readOnly} onOpen={() => setOpen(true)} />}
      <div className="flex min-h-0 flex-1 flex-col">
        {id
          ? (
            <RailVerdict.Provider value={wide && todayShown}>
              <IdeasRoot.Provider value="">
                <ActiveChat key={id} id={id} filesRev={live ? `${live.workers ?? ""}:${live.outside?.lastTs ?? ""}:${live.lastEventAt ?? ""}` : ""} root={root} divisions={divisions} changes={changes} onOpenChanges={(entry) => toFiles({ entry })} onOpenFile={readOnly || !root ? undefined : (file) => toFiles({ file })} insert={insert} onSignIn={openSignIn} signInGate={gate} onNext={onNext} />
              </IdeasRoot.Provider>
            </RailVerdict.Provider>
          )
          : <CentralWaiting rows={rows} failure={failure} readOnly={readOnly} onRetry={retry} />}
      </div>
      {/* A Central taken off the list has no chat to stand here: the Workspace does, and coming back starts a new one. */}
      {id && detailsOf === id && <LazyChatDetails id={id} onClose={() => setDetailsOf(null)} onForgot={() => { location.hash = workspaceHref(root?.id); }} />}
      <SignInSheet open={signIn !== null} auth={auth} onClose={() => setSignIn(null)} onDone={() => signIn?.retry?.()} />
    </WorkspaceFrame>
  );
}
