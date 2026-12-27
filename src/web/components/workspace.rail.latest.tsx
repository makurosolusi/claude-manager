import { useState, useSyncExternalStore } from "react";
import { History } from "lucide-react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { ProjectName } from "@/components/name.mark.tsx";
import { ChatMenuButton, type ChatActions } from "@/components/workspace.chat.menu.tsx";
import { openMenu, ROW } from "@/components/workspace.recents.tsx";
import { RenameLine, ROW_ROOM, type RenameDone } from "@/components/workspace.recents.parts.tsx";
import { RowMeta } from "@/components/workspace.projects.mark.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { cn } from "@/lib/cn.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { whoOf } from "@/lib/workspace.sidebar.managers.ts";
import { ownerOf, stateOfRow } from "@/lib/workspace.sidebar.model.ts";
import { chatWords, markOf } from "@/lib/workspace.sidebar.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ latest: "Latest chats" }, { latest: "Chat terbaru" });

/** Chats on top of the phone's drawer. */
export const LATEST_MAX = 5;
const lastAt = (m: ManagerRow): string => m.lastEventAt ?? m.createdAt;

export interface LatestChat { m: ManagerRow; root: WorkspaceRoot }

/** His latest open chats of every listed project, newest first; without the one he is in and Central, which has its own menu entry. */
export const latestChats = (managers: readonly ManagerRow[], roots: readonly WorkspaceRoot[], current: string | undefined): LatestChat[] =>
  managers.filter((m) => m.id !== current && !isCentralRow(m))
    .flatMap((m) => { const root = ownerOf(m.cwd, roots); return root ? [{ m, root }] : []; })
    .sort((a, b) => lastAt(b.m).localeCompare(lastAt(a.m)))
    .slice(0, LATEST_MAX);

/** What the projects tree, downloaded later, can do with a chat; undefined for a chat it does not list. */
export type LatestMenu = (id: string) => { of: (onRename: () => void) => ChatActions; rename: (name: string, undone: () => void) => void } | undefined;
let offered: LatestMenu | undefined;
const watchers = new Set<() => void>();
const set = (next: LatestMenu | undefined) => { offered = next; for (const tell of watchers) tell(); };
const watch = (tell: () => void) => { watchers.add(tell); return () => { watchers.delete(tell); }; };
/** Puts the menu on the latest rows; the returned call takes it back. */
export const offerLatestMenu = (next: LatestMenu) => { set(next); return () => set(undefined); };

/** One latest chat: a link, with the chat's ⋮ beside it, or the name box while he renames it. */
function LatestRow({ m, root, title, menu, href, onNavigate }: LatestChat & { title: string; menu: ReturnType<LatestMenu>; href: string; onNavigate: () => void }) {
  const [editing, setEditing] = useState(false);
  const [named, setNamed] = useState<{ was: string; name: string }>(); // the new name shows at once, until the list brings it
  const shown = named?.was === title ? named.name : title;
  const state = stateOfRow(m);
  const renamed: RenameDone | undefined = editing && menu ? (name) => { setEditing(false); if (name) { setNamed({ was: title, name }); menu.rename(name, () => setNamed(undefined)); } } : undefined;
  const look = cn(ROW, "h-auto min-h-12 py-1.5 max-sm:h-auto", menu && ROW_ROOM);
  const line = <span className="line-clamp-2 [overflow-wrap:anywhere]">{shown}</span>;
  const body = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight [&_[data-slot=meta]]:flex-nowrap">
      {renamed ? <span className="flex min-w-0"><RenameLine title={shown} onDone={renamed}>{line}</RenameLine></span> : line}
      <RowMeta who={whoOf({ agent: m.agent, ...(m.callName && m.animal ? { call: callNameOf(m), animal: m.animal } : {}) })} state={state} mark={markOf(state)} words={chatWords(state)} tail={<ProjectName name={root.name} className="max-w-full shrink-[9999]" />} at={lastAt(m)} />
    </span>
  );
  return (
    <li className="group/row relative" onContextMenu={openMenu}>
      {renamed ? <div className={look}>{body}</div> : <a href={href} onClick={onNavigate} className={look}>{body}</a>}
      {menu && <ChatMenuButton title={shown} chat={menu.of(() => setEditing(true))} />}
    </li>
  );
}

/** "Latest chats": title, what it does now, its project and how long ago; one tap opens it. */
export function LatestChats({ chats, titleOf, hrefOf, onNavigate }: { chats: readonly LatestChat[]; titleOf: (m: ManagerRow) => string; hrefOf: (root: string, chat: string) => string; onNavigate: () => void }) {
  const menu = useSyncExternalStore(watch, () => offered, () => undefined);
  if (!chats.length) return null;
  return (
    <section aria-label={SAY().latest} className="flex-none border-b px-1.5 pb-2">
      <h2 className="flex h-14 items-center gap-1.5 px-2 text-sm font-semibold"><History aria-hidden className="size-4 shrink-0 text-muted-foreground" />{SAY().latest}</h2>
      <ul className="flex flex-col">
        {chats.map(({ m, root }) => <LatestRow key={m.id} m={m} root={root} title={titleOf(m)} menu={menu?.(m.id)} href={hrefOf(root.id, m.id)} onNavigate={onNavigate} />)}
      </ul>
    </section>
  );
}
