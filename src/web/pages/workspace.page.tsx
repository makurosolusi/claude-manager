import { useEffect, useState } from "react";
import { ActiveChat } from "@/components/workspace.active.tsx";
import { WorkspacePanel } from "@/components/workspace.panel.tsx";
import { WorkspaceFrame } from "@/components/workspace.frame.tsx";
import { NewChat } from "@/components/workspace.new.tsx";
import { WorkspaceRail } from "@/components/workspace.rail.tsx";
import { ConnectingSkeleton, HostDownCard, ProblemCard } from "@/components/workspace.states.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { forget, getDivisionChoices, ManagersApiError, rename, whyOf } from "@/lib/managers.client.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useChanges } from "@/lib/workspace.changes.ts";
import { mentionText, usePanelController } from "@/lib/workspace.panel.ts";
import { classifyProblem, type AgentKey } from "@/lib/workspace.model.ts";
import { chatTitle, useRecents, useRoots } from "@/lib/workspace.use.ts";
import { workspaceHref } from "@/components/workspace.rail.tsx";

const isAgent = (v: string | null): v is AgentKey => v === "claude" || v === "manager" || (v?.startsWith("division:") ?? false);

/** `#/workspace?root=<id>&chat=<managerId>`: a claude.ai-like chat over the manager chat, for people who do not use a terminal. */
export function WorkspacePage({ params }: Pick<PageProps, "params">) {
  const { roots, error, reload } = useRoots();
  const rootId = params.get("root");
  const chat = params.get("chat") ?? undefined;
  const root = roots?.find((r) => r.id === rootId) ?? roots?.[0];
  const recents = useRecents(root?.id);
  const readOnly = useWriteMode() === false;
  const [open, setOpen] = useState(false);
  const ctl = usePanelController();
  // A read-only dashboard has no token for the files routes (decision 2): no panel there.
  const showPanel = !readOnly && !!root && !!roots;
  const changes = useChanges(root?.id, showPanel);
  const [mention, setMention] = useState<{ text: string; n: number }>();
  const [divisions, setDivisions] = useState<{ id: string; name: string }[]>([]);
  const agentParam = params.get("agent");
  const [agent, setAgent] = useState<AgentKey>(isAgent(agentParam) ? agentParam : "claude");
  useEffect(() => { if (isAgent(agentParam)) setAgent(agentParam); }, [agentParam]);
  useEffect(() => {
    let alive = true;
    getDivisionChoices(root?.id).then((d) => alive && setDivisions(d.divisions), (e: unknown) => console.warn(`divisions unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, [root?.id]);

  const live = chat ? recents.live.find((m) => m.id === chat) : undefined;
  const writable = !!live && !readOnly;
  // Header rename/delete: a failure is logged and the title simply stays; the rail shows its own failures.
  const renameChat = (name: string) => void rename(chat!, name).then(recents.reload, (e: unknown) => console.warn(`rename chat ${chat}: ${whyOf(e)}`));
  const deleteChat = () => void forget(chat!).then(() => { recents.reload(); location.hash = workspaceHref(root?.id); }, (e: unknown) => console.warn(`delete chat ${chat}: ${whyOf(e)}`));

  const browse = showPanel ? () => { ctl.setTab("files"); ctl.setOpen(true); } : undefined;

  let body;
  if (error) body = error instanceof ManagersApiError && error.startHost
    ? <HostDownCard cause={error.serverMessage} stoppedByOwner={error.stoppedByOwner} canStart={!readOnly} onStarted={reload} />
    : <ProblemCard problem={classifyProblem(error.message)} detail={error.message} onRetry={reload} />;
  else if (!roots) body = <ConnectingSkeleton />;
  else if (chat) body = <ActiveChat key={chat} id={chat} root={root} divisions={divisions} changes={changes} onOpenChanges={ctl.openChanges} insert={mention} onBrowse={browse} />;
  else if (!root) body = (
    <div className="mx-auto flex max-w-[560px] flex-col items-center gap-3 px-4 py-16 text-center">
      <h2 className="text-lg font-medium">No projects yet</h2>
      <p className="text-sm text-muted-foreground">Start a chat from the Managers page in a project folder, and the project shows up here.</p>
      <a href="#/managers" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground max-sm:min-h-11">Go to Managers</a>
    </div>
  );
  else body = <NewChat key={root.id} root={root} agent={agent} readOnly={readOnly} insert={mention} onAgent={setAgent} onChat={recents.reload} onBrowse={browse} />;

  return (
    <WorkspaceFrame
      open={open}
      setOpen={setOpen}
      title={live ? chatTitle(live, recents.titles) : chat ? "Chat" : "New chat"}
      project={root?.name}
      onRename={writable ? renameChat : undefined}
      onDelete={writable ? deleteChat : undefined}
      newChatHref={workspaceHref(root?.id)}
      details={chat ? `#/managers/${encodeURIComponent(chat)}` : undefined}
      panel={showPanel ? { open: ctl.open, toggle: ctl.toggle, node: <WorkspacePanel key={root.id} ctl={ctl} rootId={root.id} changes={changes} onMention={(path) => setMention((m) => ({ text: mentionText(path), n: (m?.n ?? 0) + 1 }))} /> } : undefined}
      rail={(close) => <WorkspaceRail roots={roots ?? []} root={root} chatId={chat} recents={recents} onNavigate={close} onChanged={recents.reload} />}
    >
      {body}
    </WorkspaceFrame>
  );
}
