import { useEffect, useRef, useState, type ComponentProps } from "react";
import { CircleAlert, FolderOpen, FolderPlus } from "lucide-react";
import { useKeyEffect } from "@/lib/key.effect.use.ts";
import { ActiveChat } from "@/components/workspace.active.tsx";
import { LazyChatDetails } from "@/components/workspace.chat.details.lazy.ts";
import { LazyDockCards } from "@/components/workspace.dock.frame.tsx";
import { handOver } from "@/components/workspace.next.chat.tsx";
import { refreshInbox } from "@/lib/use.managers.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { useCentralRedirect, usePanelLink, useQuoteInsert, useSignIn } from "@/lib/chat.page.use.ts";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { managerHash } from "@/lib/continue.session.ts";
import { deleteBlock } from "@/lib/workspace.chats.clean.ts";
import { useChatCleanup, type Act } from "@/lib/workspace.chats.use.ts";
import type { ChatPick } from "@/lib/workspace.recents.ts";
import { isUnread, markSeen, markUnread, togglePinChat } from "@/lib/workspace.sidebar.ops.ts";
import { useSidebarDoc } from "@/lib/workspace.sidebar.use.ts";
import { WorkspaceFrame } from "@/components/workspace.frame.tsx";
import { NewChat } from "@/components/workspace.new.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { OpenFolderButton } from "@/components/workspace.open.folder.tsx";
import { TasksDrawer, TasksPanel, useTasksDocked } from "@/components/tasks.panel.tsx";
import { WorkspaceRail } from "@/components/workspace.rail.tsx";
import { SignInSheet } from "@/components/workspace.signin.tsx";
import { ConnectingSkeleton, HostDownCard, PAGE_MESSAGE, ProblemCard, Strip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { chatHeader, isCentralChat, isCentralRow } from "@/lib/central.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { ManagersApiError, rename, whyOf } from "@/lib/managers.client.ts";
import { hasNativeBridge, rootForOpened } from "@/lib/native.bridge.ts";
import { isOpenFolderKey } from "@/lib/workspace.folders.ts";
import { useLine } from "@/lib/line.ts";
import { onTerminalShow } from "@/lib/terminal.goto.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { isPassing } from "@/lib/read.retry.ts";
import { useChanges } from "@/lib/workspace.changes.ts";
import { mentionToken } from "@/lib/workspace.mention.ts";
import { usePanelController } from "@/lib/workspace.panel.ts";
import { classifyProblem } from "@/lib/workspace.model.ts";
import { useNewChatAgent } from "@/lib/workspace.agent.use.ts";
import { DraftCarry } from "@/lib/workspace.draft.ts";
import { chatTitle, useRecents, useRoots } from "@/lib/workspace.use.ts";
import { isWorking, terminalChatId, terminalSessionOf, TERMINAL_UNTITLED } from "@/lib/workspace.sidebar.model.ts";
import { ReopenChat } from "@/components/workspace.reopen.tsx";
import { wantsReopen } from "@/lib/chat.reopen.ts";
import { awaitingOpen as openPending, pickRoot, readLastChat, readLastRoot, rememberChat, rememberRoot, rootOfChat } from "@/lib/workspace.restore.ts";
import { parseHash, withParams } from "@/lib/hash.route.ts";
import { settle, workspaceHref } from "@/components/workspace.rail.tsx";
import { CHAT_COLUMN, dockFits } from "@/lib/workspace.layout.ts";
import { RefreshBanner } from "@/components/workspace.refresh.tsx";
import { chatActionsShown, closeHref, tasksPlace } from "@/lib/tasks.route.ts";
import { REQUESTS_NAME, requestsShown } from "@/components/requests.toggle.tsx";
import { PhoneFirst } from "@/components/workspace.phone.tsx";
import { usePhoneFirst } from "@/lib/phone.first.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { words } from "../../lang/lang.ts";

// Not on screen at first paint: downloaded right after it (lazy.page.tsx).
const WorkspacePanel = lazyPage("WorkspacePanel", () => import("@/components/workspace.panel.tsx").then((m) => m.WorkspacePanel), { quiet: true });
export const TasksView = lazyPage("TasksView", () => import("@/components/tasks.view.tsx").then((m) => m.TasksView));
export const RequestsScreen = lazyPage("RequestsScreen", () => import("@/components/requests.screen.tsx").then((m) => m.RequestsScreen));
const OpenFolderDialog = lazyPage("OpenFolderDialog", () => import("@/components/workspace.folder.dialogs.tsx").then((m) => m.OpenFolderDialog), { quiet: true });
const NewProjectDialog = lazyPage("NewProjectDialog", () => import("@/components/workspace.folder.dialogs.tsx").then((m) => m.NewProjectDialog), { quiet: true });
/** Until its code is here, what it shows while it reads the session. */
const TerminalChat = lazyPage("TerminalChat", () => import("@/components/workspace.terminal.tsx").then((m) => m.TerminalChat), { fallback: (_, problem) => problem ?? <ConnectingSkeleton /> });
const TaskOpen = lazyPage("TaskOpen", () => import("@/components/task.window.tsx").then((m) => m.TaskOpen), { quiet: true });
const CTA = "inline-flex h-9 items-center gap-2 rounded-md px-4 text-sm font-medium disabled:opacity-60 max-sm:min-h-11";

const SAY = words(
  {
    empty: "No projects yet", emptyLine: "Open a folder or create a new project to chat about it. Projects where you already used Claude Code show up here too.",
    openFolder: "Open folder…", newProject: "New project…", tasks: "Tasks", chat: "Chat", newChat: "New chat", retry: "Retry", dismiss: "Dismiss", renameWhat: "rename the chat", nextWhat: "go on in a new chat",
    noProject: "This project is not available", noProjectLine: "It may have been moved or removed.", openProject: (name: string) => `Open ${name}`,
    couldnt: (what: string, why: string) => `Could not ${what}: ${why}`,
  },
  {
    empty: "Belum ada proyek", emptyLine: "Buka folder atau buat proyek baru untuk mengobrol tentangnya. Proyek yang sudah pernah Anda pakai dengan Claude Code juga muncul di sini.",
    openFolder: "Buka folder…", newProject: "Proyek baru…", tasks: "Tasks", chat: "Chat", newChat: "Chat baru", retry: "Coba lagi", dismiss: "Tutup", renameWhat: "mengganti nama chat", nextWhat: "lanjut di chat baru",
    noProject: "Proyek ini tidak tersedia", noProjectLine: "Mungkin sudah dipindah atau dihapus.", openProject: (name) => `Buka ${name}`,
    couldnt: (what, why) => `Tidak bisa ${what}: ${why}`,
  },
);

/** `#/workspace?root=<id>&chat=<managerId>`: a claude.ai-like chat over the manager chat, for people who do not use a terminal. */
export function WorkspacePage({ params }: Pick<PageProps, "params">) {
  const { roots, error, refreshError, reload, fresh: rootsFresh, readFailed } = useRoots();
  const rootId = params.get("root");
  const chat = params.get("chat") ?? undefined;
  const first = usePhoneFirst(usePhone(), chat);
  const { lost: away } = useLine();
  // Where to land: the link's project, else the last used, else the first. A bare `#/workspace` also reopens that project's last chat.
  const lastRoot = readLastRoot();
  const root = pickRoot(roots, rootId, lastRoot);
  // Tasks shows beside the chat (`tasks=1`) or instead of it (`view=tasks`); either way `chat` stays, so closing returns to it.
  const place = tasksPlace(params);
  const tasksTab = place === "full";
  // `view=requests`: the project's requests instead of the chat, which `chat` keeps for the way back.
  const requestsTab = requestsShown(params);
  const tasksDocked = useTasksDocked();
  // So does a link to a card of the Overview that names no chat, in the project it names; it takes the card along.
  const card = params.get("card") ?? "";
  const bare = (!rootId || (!!card && root?.id === rootId)) && !chat && place === "off" && !requestsTab;
  const recents = useRecents(root?.id);
  const lastChat = bare && root ? readLastChat(root.id) : undefined;
  // A list from memory can show a chat, not say that one is gone: that waits for this visit's read (`fresh`).
  const lastKnown = !!lastChat && recents.live.some((m) => m.id === lastChat && !isCentralRow(m));
  // Projects from memory can place a bare link when the last used one is among them; without it another project would stand in.
  const placed = rootsFresh || !!refreshError || (bare && root?.id === lastRoot);
  // A bare link stays loading until it is settled where it lands. Once its new-chat box is shown, a later read moves nothing.
  const landed = useRef(false);
  if (!bare) landed.current = false;
  const restoring = bare && !landed.current && !!root && (!placed || lastKnown || (!!lastChat && !recents.fresh && !recents.failure));
  // A landing made from kept lists is checked by the read: a project or chat that is gone ends where a bare link does.
  const fromKept = useRef<{ root: string; chat: string } | null>(null);
  const kept = fromKept.current?.root === rootId && fromKept.current?.chat === chat ? fromKept.current : null;
  const lost = !!kept && rootsFresh && (!roots?.some((r) => r.id === kept.root) || (recents.fresh && !recents.live.some((m) => m.id === kept.chat)));
  useEffect(() => {
    if (!kept) return;
    if (lost) { rememberChat(kept.root, null); location.replace(workspaceHref(undefined, undefined, { card })); }
    else if (rootsFresh && recents.fresh) fromKept.current = null;
  }, [kept, lost, rootsFresh, recents.fresh]);
  // Waiting on a read that failed: it is not waited for again.
  const listRead = recents.fresh || !!recents.failure;
  // Central has its own page: a link to its chat goes there, and it is never remembered as a project's chat.
  const managers = recents.all ?? recents.live;
  const central = isCentralChat(chat, managers);
  // Until the list is read, a link that jumps to a message or opens a card waits: the chat would use it up before the page changes.
  const toCentral = useCentralRedirect(params, managers) || ((params.has("locate") || (!!card && !!chat)) && !listRead);
  // A link that names a chat but no known project (feedback, reminders, notes): the chat's own project, not the last one used.
  const linkOnly = !lost && !!chat && !central && rootsFresh &&!!roots && !roots.some((r) => r.id === rootId);
  const ownRoot = linkOnly ? rootOfChat(roots, [...(recents.all ?? []), ...(recents.terminal ?? []).map((o) => ({ id: terminalChatId(o.sessionId), cwd: o.cwd }))], chat)?.id : undefined;
  // A project the list from memory does not have may be new: a link to it waits for the read, or for its failure.
  const unlisted = !central && !rootsFresh && !roots?.some((r) => r.id === rootId);
  const unknownRoot = (!!rootId || !!chat) && unlisted && !readFailed;
  // The read failed and the link's project is not among the kept ones: the one shown instead takes nothing from this link.
  const elsewhere = !!rootId && unlisted && readFailed;
  // The read succeeded and has no such project: said so, never another project's new chat in its place.
  const absent = !chat && !!rootId && !!root && rootsFresh && !roots!.some((r) => r.id === rootId);
  const here = elsewhere || absent ? undefined : root;
  const finding = lost || unknownRoot ||(elsewhere && !chat) || (linkOnly && (!!ownRoot || !listRead));
  useEffect(() => { if (ownRoot) location.replace(withParams(parseHash(location.hash), { root: ownRoot })); }, [ownRoot]);
  useEffect(() => {
    if (!root || !roots || finding || absent || !placed) return;
    if (!bare) { if (rootsFresh) { rememberRoot(root.id); rememberChat(root.id, central ? null : chat ?? null); } return; }
    if (!lastChat) return;
    if (lastKnown) {
      if (landed.current) return;
      fromKept.current = rootsFresh && recents.fresh ? null : { root: root.id, chat: lastChat };
      location.replace(workspaceHref(root.id, lastChat, { card }));
    }
    // A chat that was deleted since is forgotten instead of opened, and so is Central's.
    else if (recents.fresh && rootsFresh) rememberChat(root.id, null);
  }, [root?.id, roots, rootsFresh, placed, bare, chat, central, lastChat, lastKnown, recents.fresh, finding, absent]);
  const readOnly = useWriteMode() === false;
  const [open, setOpen] = useState(false);
  const ctl = usePanelController(root?.id);
  // A read-only dashboard has no token for the files routes (decision 2): no panel there.
  const showPanel = !readOnly && !!here && !!roots;
  const changes = useChanges(root?.id, showPanel);
  const [mention, setMention] = useQuoteInsert();
  usePanelLink(ctl, root?.id, params);
  // "Go to terminal": the panel may still have to download, so the wanted shell waits here for it.
  const [wantShell, setWantShell] = useState<string | null>(null);
  const { setTab, setMin, setOpen: setPanelOpen } = ctl;
  useEffect(() => (showPanel ? onTerminalShow((shell) => { setTab("terminal"); setMin(false); setPanelOpen(true); setWantShell(shell); }) : undefined), [showPanel, setTab, setMin, setPanelOpen]);
  // Who answers a new chat: the link's `agent`, the owner's pick for this project, its default team, else Manager (never plain by fallback).
  const { agent, waits: agentWaits, pick: pickAgent, divisions } = useNewChatAgent(root?.id, params.get("agent"));
  const { auth, signIn, setSignIn, openSignIn, gate } = useSignIn(readOnly);
  // Open folder… / New project…: web dialogs; in the macOS app Open folder… is the native panel (its menu owns ⌘O).
  const [folder, setFolder] = useState<FolderDialogKind | null>(null);
  const onFolder = readOnly ? undefined : setFolder;
  useEffect(() => {
    if (readOnly || hasNativeBridge()) return;
    const onKey = (e: KeyboardEvent) => {
      if (isOpenFolderKey(e, e.target as HTMLElement | null, !!document.querySelector("dialog[open]"))) { e.preventDefault(); setFolder("open"); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [readOnly]);
  // `?opened=<openedAt>` (Open Folder in the app): select that folder; read the roots once more if it is not listed yet.
  const opened = params.get("opened");
  const reloadedFor = useRef<string | null>(null);
  const [unfound, setUnfound] = useState<string | null>(null);
  useEffect(() => {
    if (!opened || !roots) return;
    const r = rootForOpened(roots, opened);
    if (r) location.replace(workspaceHref(r.id));
    else if (!rootsFresh) return;
    else if (reloadedFor.current !== opened) { reloadedFor.current = opened; reload(); }
    else setUnfound(opened);
  }, [opened, roots, rootsFresh, reload]);
  // Until the opened folder is known the page still points at the previous project: wait instead of offering a chat there.
  const awaitingOpen = openPending(opened, unfound, !!refreshError);
  // The new-chat draft goes with an Open folder to the folder it lands on; an abandoned one is dropped (see DraftCarry).
  const drafts = useRef(new DraftCarry()).current;
  const carried = drafts.carry(awaitingOpen);

  const live = chat ? recents.live.find((m) => m.id === chat) : undefined;
  // A chat whose session the owner resumed in a terminal shows that terminal's live view until the host runs it again.
  const termId = terminalSessionOf(chat) ?? (live?.outside ? live.sessionId ?? live.id : null);
  const term = termId ? live?.outside ?? recents.terminal?.find((o) => o.sessionId === termId) : undefined;
  const writable = !!live && !readOnly;
  // Header rename/delete: a failure shows above the chat, as the rail shows its own.
  const [headerFailure, setHeaderFailure] = useState<string | null>(null);
  useKeyEffect(() => setHeaderFailure(null), [chat]);
  // Chat details, for the chat it was opened on only.
  const [detailsOf, setDetailsOf] = useState<string | null>(null);
  useKeyEffect(() => setDetailsOf(null), [chat]);
  const headerAct = (what: string, run: () => Promise<unknown>, then: () => void) => {
    setHeaderFailure(null);
    run().then(then, (e: unknown) => setHeaderFailure(SAY().couldnt(what, whyOf(e))));
  };
  const renameChat = (name: string) => headerAct(SAY().renameWhat,() => rename(chat!, name), recents.reload);
  // The header's chat menu: the sidebar's own actions on the chat on screen. Central has no row there, so it cannot be pinned or put away;
  // it can still go on in a new chat.
  const tidyAct: Act = (what, run, then) => { setHeaderFailure(null); void settle(run, { onChanged: recents.reload, then, onFail: (e) => setHeaderFailure(SAY().couldnt(what, whyOf(e))) }); };
  const tidy = useChatCleanup(tidyAct, { root: root?.id, chatId: chat, onChanged: recents.reload, fail: setHeaderFailure, leave: () => { location.hash = workspaceHref(root?.id); } });
  const { doc: sidebar, apply } = useSidebarDoc();
  // Clicked while it works, the host refuses and its reason shows above the chat.
  const onNext = writable && live?.mode === "chat" ? () => headerAct(SAY().nextWhat, () => handOver(live).then((id) => { refreshInbox(); location.hash = workspaceHref(root?.id, id); }), recents.reload) : undefined;
  const chatMenu = (): ComponentProps<typeof WorkspaceFrame>["chat"] => {
    if (!chat || termId || requestsTab || !chatActionsShown(place)) return undefined;
    const details = managerHash(chat);
    if (!live) return { details };
    const onDetails = () => setDetailsOf(chat);
    if (!writable) return { details, onDetails };
    if (central) return { details, onDetails, onNext };
    const block = deleteBlock({ status: isWorking(live) ? "working" : live.status });
    const pick: ChatPick = { id: live.id, live: true, sessionId: live.sessionId ?? live.id, title: chatTitle(live), name: live.name, busy: !!block };
    const unread = !isWorking(live) && isUnread(sidebar, live.id, live.lastEventAt);
    return {
      details, onDetails, block, unread, onNext, pinned: sidebar.pinnedChats.includes(live.id),
      onPin: () => apply(togglePinChat(live.id)), onMark: () => apply(unread ? markSeen(live.id, new Date().toISOString()) : markUnread(live.id)),
      onArchive: () => tidy.archive([pick]), onDelete: () => tidy.del([pick]),
    };
  };

  // The right panel's cards download while the chat is still being read; where the panel is a drawer, opening it asks for them.
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (area.current && dockFits(area.current.clientWidth)) LazyDockCards.preload().catch((err: Error) => console.warn(err.message));
  }, []);

  const browse = showPanel ? () => { ctl.setTab("files"); ctl.setOpen(true); } : undefined;

  const tasksView = place !== "off" && <TasksView params={params} root={here} recents={recents} readOnly={readOnly} roots={roots} />;
  let body;
  if (error) body = error instanceof ManagersApiError && error.startHost
    ? <HostDownCard cause={error.serverMessage} stoppedByOwner={error.stoppedByOwner} canStart={!readOnly} onStarted={reload} />
    : <ProblemCard readOnly={readOnly} problem={classifyProblem(error.message)} detail={error.message} passing={isPassing(error)} onRetry={reload} onSignIn={openSignIn && (() => openSignIn(reload))} />;
  else if (!roots || restoring || finding || awaitingOpen || toCentral) body = <ConnectingSkeleton />;
  else if (absent) body = (
    <div className={PAGE_MESSAGE}>
      <h2 className="text-lg font-medium">{SAY().noProject}</h2>
      <p className="text-sm text-muted-foreground">{SAY().noProjectLine}</p>
      <a href={workspaceHref(root!.id)} className={`${CTA} bg-primary text-primary-foreground`}>{SAY().openProject(root!.name)}</a>
    </div>
  );
  else if (tasksTab) body = <TasksPanel place="full" params={params}>{tasksView}</TasksPanel>;
  else if (requestsTab) body = <RequestsScreen project={root?.id} readOnly={readOnly} askHref={() => closeHref(params)} backHref={closeHref(params)} params={params}
    viewHref={(extra) => workspaceHref(params.get("root") ?? undefined, chat, { view: "requests", ...extra })} />;
  else if (termId) body = <TerminalChat key={termId} sessionId={termId} session={term} />;
  // A link that asks to reopen a chat that is not open (Locate, Locate its chat) continues it as the sidebar does a past chat.
  else if (chat && wantsReopen(params) && recents.fresh && !readOnly && !(recents.all ?? recents.live).some((m) => m.id === chat)) body = <ReopenChat key={chat} chat={chat} root={root?.id} locate={params.get("locate")} />;
  else if (chat) body = <ActiveChat key={chat} id={chat} filesRev={live ? `${live.workers ?? ""}:${live.outside?.lastTs ?? ""}:${live.lastEventAt ?? ""}` : ""} root={here} divisions={divisions} changes={changes} onOpenChanges={ctl.openChanges} onOpenFile={showPanel ? ctl.openFile : undefined} insert={mention} onBrowse={browse} onSignIn={openSignIn} signInGate={gate} onNext={onNext} />;
  else if (!root) body = (
    <div className={PAGE_MESSAGE}>
      <h2 className="text-lg font-medium">{SAY().empty}</h2>
      <p className="text-sm text-muted-foreground">{SAY().emptyLine}</p>
      {onFolder && (
        <div className="flex flex-wrap justify-center gap-2">
          {hasNativeBridge()
            ? <OpenFolderButton className={`${CTA} bg-primary text-primary-foreground`}><FolderOpen aria-hidden className="size-4" />{SAY().openFolder}</OpenFolderButton>
            : <button type="button" onClick={() => setFolder("open")} className={`${CTA} bg-primary text-primary-foreground`}><FolderOpen aria-hidden className="size-4" />{SAY().openFolder}</button>}
          <button type="button" onClick={() => setFolder("new")} className={`${CTA} border hover:bg-accent`}><FolderPlus aria-hidden className="size-4" />{SAY().newProject}</button>
        </div>
      )}
    </div>
  );
  else {
    landed.current = bare;
    body = <NewChat key={root.id} root={root} agent={agent} agentWaits={agentWaits} draft={carried} carry={drafts} readOnly={readOnly} insert={mention} onAgent={pickAgent} onChat={recents.reload} onBrowse={browse} onSignIn={openSignIn} signInGate={gate} />;
  }

  const header = chatHeader(!tasksTab && !requestsTab && !termId && central,
    tasksTab ? SAY().tasks : requestsTab ? REQUESTS_NAME().requests : live ? chatTitle(live) : termId ? recents.terminal?.find((o) => o.sessionId === termId)?.title ?? TERMINAL_UNTITLED : chat || absent ? SAY().chat : SAY().newChat,
    awaitingOpen || finding || absent ? undefined : root?.name);
  return (
    <WorkspaceFrame
      open={open}
      setOpen={setOpen}
      title={header.title}
      project={header.project}
      needs={first}
      away={away && (body.type !== ActiveChat || first.shown)}
      onRename={writable && !requestsTab && chatActionsShown(place) ? renameChat : undefined}
      chat={chatMenu()}
      newChatHref={workspaceHref(root?.id)}
      notice={tidy.toast && <UndoToast toast={tidy.toast} onUndo={tidy.toast.undo && tidy.undo} onClose={tidy.dismiss} />}
      panel={showPanel ? { open: ctl.open, toggle: ctl.toggle, max: ctl.max && (ctl.tab === "preview" || ctl.tab === "terminal"), min: ctl.min && ctl.tab === "terminal", node: <WorkspacePanel key={here.id} ctl={ctl} rootId={here.id} chatId={chat ?? null} changes={changes} wantShell={wantShell} onWantedShell={() => setWantShell(null)} onMention={(path) => { const text = mentionToken(path); if (text) setMention((m) => ({ text, n: (m?.n ?? 0) + 1 })); }} onMentionItems={(items) => setMention((m) => ({ items, n: (m?.n ?? 0) + 1 }))} onAsk={(text) => setMention((m) => ({ text, n: (m?.n ?? 0) + 1 }))} /> } : undefined}
      tasks={place === "panel" && roots ? { docked: tasksDocked, node: tasksDocked ? <TasksPanel place="panel" params={params}>{tasksView}</TasksPanel> : <TasksDrawer params={params}><TasksPanel place="panel" params={params} autoFocus>{tasksView}</TasksPanel></TasksDrawer> } : undefined}
      rail={(close) => <WorkspaceRail roots={roots ?? []} root={root} chatId={chat} recents={recents} onNavigate={() => { close(); first.close(); }} onChanged={recents.reload} onRootsChanged={reload} auth={auth} onSignIn={openSignIn && (() => openSignIn())} onFolder={onFolder} />}
    >
      {refreshError && <RefreshBanner list="projects" error={refreshError} onRetry={reload} />}
      {recents.outage && !error && <RefreshBanner list="chats" error={recents.outage} onRetry={recents.reload} />}
      {headerFailure && (
        <div className={`${CHAT_COLUMN} pt-2`}>
          <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={() => setHeaderFailure(null)}>{SAY().dismiss}</Button>}>{headerFailure}</Strip>
        </div>
      )}
      {/* The chat stays drawn under the list, so its place, its text and a voice talk go on. */}
      <div ref={area} className={`relative flex min-h-0 flex-1 flex-col ${first.shown ? "isolate" : ""}`}>
        <div inert={first.shown} className="flex min-h-0 flex-1 flex-col">{body}</div>
        {first.shown && <PhoneFirst chat={chat} title={chat && live ? chatTitle(live) : undefined} onClose={first.close} />}
      </div>
      {folder === "open" && <OpenFolderDialog onClose={() => setFolder(null)} />}
      {folder === "new" && <NewProjectDialog onClose={() => setFolder(null)} />}
      {chat && detailsOf === chat && <LazyChatDetails id={chat} onClose={() => setDetailsOf(null)} onForgot={recents.reload} />}
      <SignInSheet open={signIn !== null} auth={auth} onClose={() => setSignIn(null)} onDone={() => signIn?.retry?.()} />
      <TaskOpen readOnly={readOnly} managers={recents.loaded && !recents.outage ? recents.all ?? recents.live : undefined} />
    </WorkspaceFrame>
  );
}
