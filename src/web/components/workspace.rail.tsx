import { useState } from "react";
import { Check, ChevronsUpDown, FolderOpen, House, LoaderCircle, SquarePen } from "lucide-react";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { runContinue } from "@/lib/continue.session.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import type { PastChat, Recents } from "@/lib/workspace.use.ts";

/** Hash of the Workspace for a project and (optionally) a chat. */
export const workspaceHref = (root: string | undefined, chat?: string, extra: Record<string, string> = {}): string => hashHref("/workspace", { root, chat, ...extra });

const ROW = "flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

interface Props {
  roots: WorkspaceRoot[];
  root: WorkspaceRoot | undefined;
  chatId: string | undefined;
  recents: Recents;
  onNavigate: () => void;
}

/** Left rail: New chat, the project switcher, and Recents (live chats, then past sessions that can be continued). */
export function WorkspaceRail({ roots, root, chatId, recents, onNavigate }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const resume = async (o: PastChat) => {
    setBusyId(o.sessionId);
    setFailure(null);
    const r = await runContinue(o);
    setBusyId(null);
    if (r.ok) { location.hash = workspaceHref(root?.id, r.id); onNavigate(); }
    else setFailure("Could not reopen that chat. It may be open somewhere else.");
  };
  return (
    <nav aria-label="Chats" className="flex h-full min-h-0 w-full flex-col gap-3 bg-card p-3 text-foreground">
      <a href={workspaceHref(root?.id)} onClick={onNavigate} className={cn(ROW, "border bg-background font-medium shadow-xs")}>
        <SquarePen aria-hidden className="size-4 shrink-0" />New chat
      </a>
      <Popover label="Switch project" trigger={(p) => (
        <button type="button" aria-haspopup="dialog" aria-label={`Project: ${root?.name ?? "none"}`} {...p} className={ROW}>
          <FolderOpen aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{root?.name ?? "No project"}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      )}>
        <div role="menu" aria-label="Projects">
          {roots.map((r) => (
            <a key={r.id} role="menuitemradio" aria-checked={r.id === root?.id} href={workspaceHref(r.id)} onClick={onNavigate} className="flex min-h-11 flex-col gap-0.5 px-3 py-2 text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9">
              <span className="flex items-center gap-2"><span className="flex-1 truncate">{r.name}</span>{r.id === root?.id && <Check aria-hidden className="size-4" />}</span>
              <span className="truncate text-xs text-muted-foreground">{r.path_display}</span>
            </a>
          ))}
          {roots.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">No projects yet</p>}
        </div>
      </Popover>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <h2 className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">Recents</h2>
        {!recents.loaded && <div role="status" aria-label="Loading chats" className="flex flex-col gap-1.5 px-2.5 pt-1"><div className="h-7 animate-pulse rounded-lg bg-muted" /><div className="h-7 animate-pulse rounded-lg bg-muted" /></div>}
        {recents.loaded && recents.live.length + recents.past.length === 0 && <p className="px-2.5 py-1 text-sm text-muted-foreground">Your chats will show up here.</p>}
        <ul className="flex flex-col gap-0.5">
          {recents.live.map((m) => (
            <li key={m.id}>
              <a href={workspaceHref(root?.id, m.id)} onClick={onNavigate} aria-current={m.id === chatId ? "page" : undefined} className={cn(ROW, "flex-col items-start gap-0", m.id === chatId && "bg-accent")}>
                <span className="w-full truncate">{m.name ?? "New chat"}</span>
                <span className="text-xs text-muted-foreground"><RelativeTime iso={m.lastEventAt ?? m.createdAt} />{m.status === "working" ? " · working" : m.status === "needs_you" ? " · needs you" : ""}</span>
              </a>
            </li>
          ))}
          {recents.past.map((o) => (
            <li key={o.sessionId}>
              <button type="button" disabled={busyId !== null} onClick={() => void resume(o)} className={cn(ROW, "flex-col items-start gap-0")}>
                <span className="flex w-full items-center gap-1.5"><span className="min-w-0 flex-1 truncate">{o.title ?? "Earlier chat"}</span>{busyId === o.sessionId && <LoaderCircle aria-label="Opening" className="size-3.5 motion-safe:animate-spin" />}</span>
                {o.lastTs && <span className="text-xs text-muted-foreground"><RelativeTime iso={o.lastTs} /></span>}
              </button>
            </li>
          ))}
        </ul>
        {recents.more && <button type="button" onClick={recents.loadMore} className={cn(ROW, "text-muted-foreground")}>Show more</button>}
        {failure && <p role="alert" className="px-2.5 pt-2 text-xs text-tone-danger-fg">{failure}</p>}
      </div>
      <a href="#/" className={cn(ROW, "text-muted-foreground lg:hidden")}><House aria-hidden className="size-4 shrink-0" />Back to dashboard</a>
    </nav>
  );
}
