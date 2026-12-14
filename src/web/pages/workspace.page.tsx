import { useEffect, useRef, useState } from "react";
import { CircleAlert, FolderOpen, FolderPlus } from "lucide-react";
import { ActiveChat } from "@/components/workspace.active.tsx";
import { WorkspacePanel } from "@/components/workspace.panel.tsx";
import type { ComposerInsert } from "@/components/workspace.composer.tsx";
import { WorkspaceFrame } from "@/components/workspace.frame.tsx";
import { NewChat } from "@/components/workspace.new.tsx";
import { NewProjectDialog, OpenFolderDialog, type FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { OpenFolderButton } from "@/components/workspace.open.folder.tsx";
import { TasksView } from "@/components/tasks.view.tsx";
import { WorkspaceRail } from "@/components/workspace.rail.tsx";
import { TerminalChat } from "@/components/workspace.terminal.tsx";
import { SignInSheet } from "@/components/workspace.signin.tsx";
import { ConnectingSkeleton, HostDownCard, ProblemCard, Strip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useAuth } from "@/lib/claude.auth.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { forget, getDivisionChoices, ManagersApiError, rename, whyOf } from "@/lib/managers.client.ts";
import { hasNativeBridge, rootForOpened } from "@/lib/native.bridge.ts";
import { isOpenFolderKey } from "@/lib/workspace.folders.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useChanges } from "@/lib/workspace.changes.ts";
import { mentionToken } from "@/lib/workspace.mention.ts";
import { usePanelController } from "@/lib/workspace.panel.ts";
import { classifyProblem, isAgentKey, readLastAgent, rememberAgent, type AgentKey } from "@/lib/workspace.model.ts";
import { chatTitle, useRecents, useRoots } from "@/lib/workspace.use.ts";
import { terminalSessionOf, TERMINAL_UNTITLED } from "@/lib/workspace.sidebar.model.ts";
import { pickRoot, readLastChat, readLastRoot, rememberChat, rememberRoot } from "@/lib/workspace.restore.ts";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

const CTA = "inline-flex h-9 items-center gap-2 rounded-md px-4 text-sm font-medium disabled:opacity-60 max-sm:min-h-11";

/** `#/workspace?root=<id>&chat=<managerId>`: a claude.ai-like chat over the manager chat, for people who do not use a terminal. */
export function WorkspacePage({ params }: Pick<PageProps, "params">) {
  const { roots, error, refreshError, reload } = useRoots();
  const rootId = params.get("root");
  const chat = params.get("chat") ?? undefined;
  // Where to land: the link's project, else the last used, else the first. A bare `#/workspace` also reopens that project's last chat.
  const root = pickRoot(roots, rootId, readLastRoot());
  const tasksTab = params.get("view") === "tasks";
  const bare = !rootId && !chat && !tasksTab;
  const recents = useRecents(root?.id);
  const lastChat = bare && root ? readLastChat(root.id) : undefined;
  const restoring = !!lastChat && !recents.loaded;
  useEffect(() => {
    if (!root || !roots) return;
    if (!bare) { rememberRoot(root.id); rememberChat(root.id, chat ?? null); return; }
    if (!lastChat || !recents.loaded) return;
    // A chat that was deleted since is forgotten instead of opened.
    if (recents.live.some((m) => m.id === lastChat)) location.replace(workspaceHref(root.id, lastChat));
    else rememberChat(root.id, null);
  }, [root?.id, roots, bare, chat, lastChat, recents.loaded]);
  const readOnly = useWriteMode() === false;
  const [open, setOpen] = useState(false);
  const ctl = usePanelController(root?.id);
  // A read-only dashboard has no token for the files routes (decision 2): no panel there.
  const showPanel = !readOnly && !!root && !!roots;
  const changes = useChanges(root?.id, showPanel);
  const [mention, setMention] = useState<ComposerInsert>();
  const [divisions, setDivisions] = useState<{ id: string; name: string }[]>([]);
  const agentParam = params.get("agent");
  // Who answers a new chat: the link's `agent`, else the one last picked in this project (remembered like the model), else Claude.
  const [agent, setAgent] = useState<AgentKey>(isAgentKey(agentParam) ? agentParam : "claude");
  const pickAgent = (k: AgentKey) => { setAgent(k); if (root) rememberAgent(root.id, k); };
  useEffect(() => { if (isAgentKey(agentParam)) pickAgent(agentParam); else if (root) setAgent(readLastAgent(root.id) ?? "claude"); }, [agentParam, root?.id]);
  const auth = useAuth();
  // Sign-in sheet: offered once up front when Claude cannot answer (so a first message is never lost), and from a signed-out card.
  const [signIn, setSignIn] = useState<{ retry?: () => void } | null>(null);
  const offered = useRef(false);
  const authState = auth.view?.state;
  useEffect(() => {
    if (readOnly || offered.current || (authState !== "signed-out" && authState !== "missing")) return;
    offered.current = true;
    setSignIn({});
  }, [authState, readOnly]);
  const openSignIn = readOnly ? undefined : (retry?: () => void) => setSignIn({ retry });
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
  useEffect(() => {
    if (!opened || !roots) return;
    const r = rootForOpened(roots, opened);
    if (r) location.replace(workspaceHref(r.id));
    else if (reloadedFor.current !== opened) { reloadedFor.current = opened; reload(); }
  }, [opened, roots, reload]);
  useEffect(() => {
    let alive = true;
    getDivisionChoices(root?.id).then((d) => {
      if (!alive) return;
      setDivisions(d.divisions);
      // A remembered division that was deleted since would fail the start: fall back to Claude.
      setAgent((a) => (a.startsWith("division:") && !d.divisions.some((x) => `division:${x.id}` === a) ? "claude" : a));
    }, (e: unknown) => console.warn(`divisions unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, [root?.id]);

  const live = chat ? recents.live.find((m) => m.id === chat) : undefined;
  // A chat whose session the owner resumed in a terminal shows that terminal's live view until the host runs it again.
  const termId = terminalSessionOf(chat) ?? (live?.outside ? live.sessionId ?? live.id : null);
  const term = termId ? live?.outside ?? recents.terminal?.find((o) => o.sessionId === termId) : undefined;
  const writable = !!live && !readOnly;
  // Header rename/delete: a failure shows above the chat, as the rail shows its own.
  const [headerFailure, setHeaderFailure] = useState<string | null>(null);
  useEffect(() => setHeaderFailure(null), [chat]);
  const headerAct = (what: string, run: () => Promise<unknown>, then: () => void) => {
    setHeaderFailure(null);
    run().then(then, (e: unknown) => setHeaderFailure(`Could not ${what}: ${whyOf(e)}`));
  };
  const renameChat = (name: string) => headerAct("rename the chat", () => rename(chat!, name), recents.reload);
  const deleteChat = () => headerAct("delete the chat", () => forget(chat!), () => { recents.reload(); location.hash = workspaceHref(root?.id); });

  const browse = showPanel ? () => { ctl.setTab("files"); ctl.setOpen(true); } : undefined;

  let body;
  if (error) body = error instanceof ManagersApiError && error.startHost
    ? <HostDownCard cause={error.serverMessage} stoppedByOwner={error.stoppedByOwner} canStart={!readOnly} onStarted={reload} />
    : <ProblemCard readOnly={readOnly} problem={classifyProblem(error.message)} detail={error.message} onRetry={reload} onSignIn={openSignIn && (() => openSignIn(reload))} />;
  else if (!roots || restoring) body = <ConnectingSkeleton />;
  else if (tasksTab) body = <TasksView params={params} root={root} recents={recents} readOnly={readOnly} />;
  else if (termId) body = <TerminalChat key={termId} sessionId={termId} session={term} />;
  else if (chat) body = <ActiveChat key={chat} id={chat} filesRev={live ? `${live.workers ?? ""}:${live.outside?.lastTs ?? ""}:${live.lastEventAt ?? ""}` : ""} root={root} divisions={divisions} changes={changes} onOpenChanges={ctl.openChanges} onOpenFile={showPanel ? ctl.openFile : undefined} insert={mention} onBrowse={browse} onSignIn={openSignIn} />;
  else if (!root) body = (
    <div className="mx-auto flex max-w-[560px] flex-col items-center gap-3 px-4 py-16 text-center">
      <h2 className="text-lg font-medium">No projects yet</h2>
      <p className="text-sm text-muted-foreground">Open a folder or create a new project to chat about it. Projects where you already used Claude Code show up here too.</p>
      {onFolder && (
        <div className="flex flex-wrap justify-center gap-2">
          {hasNativeBridge()
            ? <OpenFolderButton className={`${CTA} bg-primary text-primary-foreground`}><FolderOpen aria-hidden className="size-4" />Open folder…</OpenFolderButton>
            : <button type="button" onClick={() => setFolder("open")} className={`${CTA} bg-primary text-primary-foreground`}><FolderOpen aria-hidden className="size-4" />Open folder…</button>}
          <button type="button" onClick={() => setFolder("new")} className={`${CTA} border hover:bg-accent`}><FolderPlus aria-hidden className="size-4" />New project…</button>
        </div>
      )}
    </div>
  );
  else body = <NewChat key={root.id} root={root} agent={agent} readOnly={readOnly} insert={mention} onAgent={pickAgent} onChat={recents.reload} onBrowse={browse} onSignIn={openSignIn} />;

  return (
    <WorkspaceFrame
      open={open}
      setOpen={setOpen}
      title={tasksTab ? "Tasks" : live ? chatTitle(live, recents.titles) : termId ? recents.terminal?.find((o) => o.sessionId === termId)?.title ?? TERMINAL_UNTITLED : chat ? "Chat" : "New chat"}
      project={root?.name}
      onRename={writable ? renameChat : undefined}
      onDelete={writable ? deleteChat : undefined}
      newChatHref={workspaceHref(root?.id)}
      details={chat && !termId ? `#/managers/${encodeURIComponent(chat)}` : undefined}
      panel={showPanel ? { open: ctl.open, toggle: ctl.toggle, node: <WorkspacePanel key={root.id} ctl={ctl} rootId={root.id} changes={changes} onMention={(path) => { const text = mentionToken(path); if (text) setMention((m) => ({ text, n: (m?.n ?? 0) + 1 })); }} onMentionItems={(items) => setMention((m) => ({ items, n: (m?.n ?? 0) + 1 }))} onAsk={(text) => setMention((m) => ({ text, n: (m?.n ?? 0) + 1 }))} /> } : undefined}
      rail={(close) => <WorkspaceRail roots={roots ?? []} root={root} chatId={chat} recents={recents} onNavigate={close} onChanged={recents.reload} onRootsChanged={reload} auth={auth} onSignIn={openSignIn && (() => openSignIn())} onFolder={onFolder} />}
    >
      {refreshError && (
        <div className={`${CHAT_COLUMN} pt-2`}>
          <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={reload}>Retry</Button>}>Could not refresh the project list: {refreshError.message}</Strip>
        </div>
      )}
      {headerFailure && (
        <div className={`${CHAT_COLUMN} pt-2`}>
          <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={() => setHeaderFailure(null)}>Dismiss</Button>}>{headerFailure}</Strip>
        </div>
      )}
      {body}
      {folder === "open" && <OpenFolderDialog onClose={() => setFolder(null)} />}
      {folder === "new" && <NewProjectDialog onClose={() => setFolder(null)} />}
      <SignInSheet open={signIn !== null} auth={auth} onClose={() => setSignIn(null)} onDone={() => signIn?.retry?.()} />
    </WorkspaceFrame>
  );
}
