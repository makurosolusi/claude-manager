import { useEffect, useRef, useState } from "react";
import { Archive, BrushCleaning, ChevronDown, ChevronRight, Menu, Search, SquarePen } from "lucide-react";
import { SHELL_MENU_EVENT } from "@/components/shell.drawer.tsx";
import { ArchivedList } from "@/components/workspace.archived.tsx";
import { ChatsList, keyOf, type ChatsView, type Item, type LiveItem, type PastItem } from "@/components/workspace.chats.list.tsx";
import { CleanupDialog } from "@/components/workspace.cleanup.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { ProjectsPane } from "@/components/workspace.projects.tsx";
import { ChatsFound } from "@/components/workspace.chats.found.tsx";
import { CHAT_ROW_ATTR, ROW } from "@/components/workspace.recents.tsx";
import { SelectionBar } from "@/components/workspace.recents.parts.tsx";
import type { Auth } from "@/components/workspace.signin.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { useChatSearch } from "@/lib/chat.search.client.ts";
import { takeEscape } from "@/lib/escape.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { runContinue } from "@/lib/continue.session.ts";
import { rename, whyOf } from "@/lib/managers.client.ts";
import { plural } from "@/lib/format.ts";
import { rangeIds, toggleIds } from "@/lib/sessions.archive.ts";
import { groupRecents } from "@/lib/workspace.model.ts";
import { CHATS_PANEL_ID, useChatsPanel, type ChatsPanel } from "@/lib/workspace.chats.panel.ts";
import { useTeams } from "@/components/managers.persona.ts";
import { managerMarkOf } from "@/lib/workspace.manager.mark.ts";
import { deleteSummary, KEPT_NOTE } from "@/lib/workspace.chats.clean.ts";
import { useChatCleanup } from "@/lib/workspace.chats.use.ts";
import { clearTitle, usePastNames, type ChatPick } from "@/lib/workspace.recents.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { rowTitle } from "@/lib/workspace.title.ts";
import { chatTitle, type PastChat, type Recents } from "@/lib/workspace.use.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { LatestChats, latestChats } from "@/components/workspace.rail.latest.tsx";
import { TasksToggle } from "@/components/tasks.toggle.tsx";
import { AuthStatus } from "@/components/workspace.rail.auth.tsx";
import { CompactChats, CompactToggle } from "@/components/workspace.rail.compact.tsx";
import type { ManagerRow } from "../../server/managers.types.ts";

/** Hash of the Workspace for a project and (optionally) a chat. */
export const workspaceHref = (root: string | undefined, chat?: string, extra: Record<string, string> = {}): string => hashHref("/workspace", { root, chat, ...extra });

interface Props {
  roots: WorkspaceRoot[];
  root: WorkspaceRoot | undefined;
  chatId: string | undefined;
  recents: Recents;
  onNavigate: () => void;
  /** A chat was renamed or deleted here: read Recents again. */
  onChanged?: () => void;
  /** A project was removed from or restored to the Workspace: read `roots` again. */
  onRootsChanged?: () => void;
  /** Claude sign-in state for the status at the bottom; absent: the status is not shown. */
  auth?: Pick<Auth, "view" | "err">;
  /** Opens the sign-in sheet (signed out, signing in, or Claude Code missing). */
  onSignIn?: () => void;
  /** Opens a folder dialog (absent in a read-only dashboard). */
  onFolder?: (kind: FolderDialogKind) => void;
}

export { authStatus, CONNECTION_TEXT } from "@/components/workspace.rail.auth.tsx";

/** Runs a rail action, then reads Recents again. Also after a failure: chats stopped before the error did change. */
export const settle = (run: () => Promise<unknown>, o: { onChanged?: () => void; then?: () => void; onFail: (e: unknown) => void }): Promise<void> =>
  run().then(() => { o.onChanged?.(); o.then?.(); }, (e: unknown) => { o.onFail(e); o.onChanged?.(); });

/** The picked chats among all of the list, also ones the search hides: the selection bar stays while any is picked. */
export const chosenOf = <T,>(items: readonly T[], picked: ReadonlySet<string>, key: (i: T) => string): T[] => items.filter((i) => picked.has(key(i)));

/** What Archive and Delete hand on: an open chat is stopped first, a past one is not (single and bulk alike). */
export const pickOf = (i: Item): ChatPick => (i.kind === "live" ? { id: i.c.id, live: true, sessionId: i.c.sessionId, title: i.title } : { id: i.o.sessionId, live: false, sessionId: i.o.sessionId, title: i.title });
const blockOf = (i: Item): string | undefined => (i.kind === "live" ? i.c.deleteBlock : undefined);

interface Ask { op: "archive" | "delete"; title: string; body: string; label: string; picks: ChatPick[] }

const DELETE_BODY = `They leave the list; a chat that is working is kept and named. ${KEPT_NOTE}`;
const titleOf = (m: ManagerRow): string => rowTitle(m, chatTitle(m));
/** Lines shown of what was said, under the titles that match. */
const SAID_ROWS = 8;
const FOOT ="flex-1 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground";

/** The left column: the projects pane (collapses to a strip), and below it the chats of the project in view. */
export function WorkspaceRail(p: Props) {
  const { root, recents, onNavigate, auth, onSignIn } = p;
  const panel = useChatsPanel();
  const [archived, setArchived] = useState(false);
  useEffect(() => setArchived(false), [root?.id]); // another project opens on its chats, never on the previous project's archive
  const phone = usePhone();
  const pane = (
    <ProjectsPane chats={panel} roots={p.roots} root={root} chatId={p.chatId} managers={recents.all ?? recents.live} terminal={recents.terminal} titleOf={titleOf} onNavigate={onNavigate} onFolder={p.onFolder} onRootsChanged={p.onRootsChanged}
      compactChats={<CompactChats project={root && { name: root.name, path: root.path_display }} newChatHref={workspaceHref(root?.id)} archived={archived} onNavigate={onNavigate} auth={auth} onSignIn={onSignIn} onArchived={() => setArchived(true)} />}>
      {(view) => <ChatsNav {...p} view={view} panel={panel} archived={archived} setArchived={setArchived} />}
    </ProjectsPane>
  );
  if (!phone) return pane;
  // The phone's drawer: his latest chats first, then the pane at its full use; a low screen scrolls the two as one.
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <LatestChats chats={latestChats(recents.all ?? recents.live, p.roots, p.chatId)} titleOf={titleOf} hrefOf={workspaceHref} onNavigate={onNavigate} />
      <div className="min-h-[34rem] flex-1">{pane}</div>
    </div>
  );
}

/** The chats of the project in view: New chat, a search, the list (open ones, then earlier ones by date: rename, archive, delete to the trash with Undo, clear, multi-select), then Archived, Clean up…, Tasks and the Claude sign-in status. */
function ChatsNav({ root, chatId, recents, onNavigate, onChanged, auth, onSignIn, view, panel, archived, setArchived }: Props & { view: ChatsView; panel: ChatsPanel; archived: boolean; setArchived: (on: boolean) => void }) {
  const teams = useTeams();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<Ask | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const anchor = useRef<string | null>(null);
  const { names, setName } = usePastNames();
  const resume = async (o: PastChat) => {
    setBusyId(o.sessionId);
    setFailure(null);
    const r = await runContinue(o);
    setBusyId(null);
    if (r.ok) { location.hash = workspaceHref(root?.id, r.id); setQ(""); onNavigate(); }
    else setFailure("Could not reopen that chat. It may be open somewhere else.");
  };
  const act = (what: string, run: () => Promise<unknown>, then?: () => void) => {
    setFailure(null);
    void settle(run, { onChanged, then, onFail: (e) => setFailure(`Could not ${what}: ${whyOf(e)}`) });
  };
  const live = view.lines.map((c): LiveItem => ({ kind: "live", c, title: c.title, at: c.at }));
  const past = recents.past.map((o): PastItem => ({ kind: "past", o, title: names[o.sessionId] ?? o.title ?? "Earlier chat", at: o.lastTs }));
  const items: Item[] = [...live, ...past];
  const needle = q.trim().toLowerCase();
  const said = useChatSearch(archived || !root ? "" : q, { root: root?.id, limit: SAID_ROWS });
  const list = useRef<HTMLDivElement>(null);
  /** Opens the first row; `eager`: Enter came before there was one, so the first to arrive opens. */
  const eager = useRef(false);
  const openFirst = () => { const row = list.current?.querySelector<HTMLElement>(`[${CHAT_ROW_ATTR}] :is(a,button)`); row?.click(); return !!row; };
  useEffect(() => { if (eager.current && !said.busy) { eager.current = false; openFirst(); } }, [said.busy]);
  /** A chat was opened from the search: the list is whole again. */
  const opened = () => { setQ(""); onNavigate(); };
  const found = (i: Item) => i.title.toLowerCase().includes(needle);
  const open = live.filter(found);
  const groups = groupRecents(past.filter(found), (i) => i.at, new Date());
  const order = [...open.filter((i) => !i.c.terminal), ...groups.flatMap((g) => g.items)].map(keyOf);
  const chosen = chosenOf(items, picked, keyOf);
  const pick = (k: string, range: boolean) => {
    setPicked((cur) => (range ? rangeIds(cur, order, anchor.current, k, true) : toggleIds(cur, [k])));
    anchor.current = k;
  };
  const clearPicks = () => { setPicked(new Set()); anchor.current = null; };
  const clean = useChatCleanup(act, { root: root?.id, chatId, onChanged, fail: setFailure, after: clearPicks, leave: () => { location.hash = workspaceHref(root?.id); } });
  const bulkArchive = (list: Item[]) => (list.some((i) => i.kind === "live")
    ? setAsk({ op: "archive", title: `Archive ${plural(list.length, "chat")}?`, label: "Archive", picks: list.map(pickOf), body: "Claude stops working on the open ones. The conversations stay saved, and Archived brings them back." })
    : clean.archive(list.map(pickOf)));
  const bulkDelete = (list: Item[]) => setAsk({ op: "delete", title: `Delete ${plural(list.length, "chat")}?`, label: `Delete ${plural(list.length, "chat")}`, picks: list.map(pickOf),
    body: `${deleteSummary(list.map(pickOf))} ${DELETE_BODY}` });
  const blocked = chosen.filter((i) => blockOf(i) !== undefined);
  return (
    <nav aria-label="Chats" className="flex h-full min-h-0 w-full flex-col text-foreground">
      <div className="flex h-10 flex-none items-center gap-1 px-2 pt-1 max-sm:h-12">
        <Tooltip side="bottom" content={<span className="flex items-center gap-2">{panel.open ? "Fold chats" : "Show chats"}<kbd className="font-sans text-muted-foreground">⌥H</kbd></span>}>
          <button type="button" aria-label={panel.open ? "Fold chats" : "Show chats"} aria-expanded={panel.open} aria-controls={CHATS_PANEL_ID} aria-keyshortcuts="Alt+H" onClick={panel.toggle}
            className={`inline-flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}>
            {panel.open ? <ChevronDown aria-hidden className="size-4" /> : <ChevronRight aria-hidden className="size-4" />}
          </button>
        </Tooltip>
        <h2 className="min-w-0 flex-1 truncate px-1 text-xs font-medium text-fg-subtle" title={root?.path_display}>{root ? <><span className="sr-only">Chats in </span><span className="text-sm font-semibold text-foreground">{root.name}</span></> : "Chats"}</h2>
        <Tooltip side="bottom" content={<span className="flex items-center gap-2">New chat{root ? ` in ${root.name}` : ""}<kbd className="font-sans text-muted-foreground">⌘⇧O</kbd></span>}>
          <a data-new-chat="" href={workspaceHref(root?.id)} onClick={onNavigate} aria-keyshortcuts="Meta+Shift+O" className={`inline-flex h-8 flex-none items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium hover:bg-accent max-sm:h-11 ${FOCUS}`}><SquarePen aria-hidden className="size-3.5" />New chat</a>
        </Tooltip>
        <CompactToggle />
      </div>
      {panel.open && <div className="px-2 pt-1">
        <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 max-sm:h-11">
          <Search aria-hidden className="size-3.5 flex-none text-muted-foreground" />
          <input type="search" aria-label="Search chats" placeholder="Search chats" value={q} onChange={(e) => { eager.current = false; setQ(e.target.value); }} onKeyDown={(e) => {
            if (e.key === "Escape" && q) { e.preventDefault(); setQ(""); }
            else if (e.key === "Enter" && needle && !e.nativeEvent.isComposing) { e.preventDefault(); if (!openFirst()) eager.current = said.busy; }
          }} className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground" />
        </label>
      </div>}
      {panel.open && <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2" onKeyDown={(e) => { if (picked.size && takeEscape(e)) clearPicks(); }}>
        {archived && <ArchivedList key={clean.version} root={root?.id} names={names} query={q} onRestored={() => onChanged?.()} onTrash={(id, title) => clean.del([{ id, live: false, sessionId: id, title }])} />}
        {!archived && !recents.loaded && <div role="status" aria-label="Loading chats" className="flex flex-col gap-1.5 pt-3">{[0, 1, 2, 3].map((i) => <div key={i} className="h-6 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />)}</div>}
        {!archived && recents.loaded && items.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">Your chats will show up here.</p>}
        {!archived && (
          <ChatsList view={view} open={open} past={groups} hrefOf={(id) => workspaceHref(root?.id, id)} chatId={chatId} onNavigate={opened} busyId={busyId} byOf={(o) => managerMarkOf(o.agent, teams)?.label}
            selectOf={(k) => ({ mode: picked.size > 0, on: picked.has(k), pick: (range) => pick(k, range) })} onOpenPast={(o) => void resume(o)}
            onRename={(i, name) => (i.kind === "live" ? act("rename the chat", () => rename(i.c.id, name)) : setName(i.o.sessionId, name))} onArchive={(i) => clean.archive([pickOf(i)])} onDelete={(i) => clean.del([pickOf(i)])}
            onClear={(group, list) => setAsk({ op: "archive", title: clearTitle(list.length, group), label: `Clear ${plural(list.length, "chat")}`, picks: list.map(pickOf), body: "They leave the list. The conversations stay saved on this computer, and you can bring them back from Archived." })} />
        )}
        {!archived && needle && <ChatsFound query={q.trim()} found={said} titles={open.length + groups.length > 0} names={names} onOpen={opened} />}
        {!archived && recents.more && !needle && <button type="button" onClick={recents.loadMore} className={cn(ROW, "mt-1 text-muted-foreground")}>Show more</button>}
        {!archived && chosen.length > 0 && <SelectionBar count={chosen.length} onCancel={clearPicks} onArchive={() => bulkArchive(chosen)} onDelete={() => bulkDelete(chosen)}
          block={blocked.length ? `${plural(blocked.length, "selected chat")} can't be deleted while ${blocked.length === 1 ? "it is" : "they are"} working or waiting for you. Deselect ${blocked.length === 1 ? "it" : "them"}.` : null} />}
        {clean.toast && <UndoToast toast={clean.toast} onUndo={clean.toast.undo && clean.undo} onClose={clean.dismiss} />}
        {failure && <p role="alert" className="px-2 pt-2 text-xs text-tone-danger-fg">{failure}</p>}
      </div>}
      <div className="flex flex-none flex-col gap-px border-t p-2">
        <div className="flex gap-1">
          <button type="button" aria-pressed={archived} onClick={() => { setArchived(!archived); clearPicks(); }} className={cn(ROW, FOOT)}><Archive aria-hidden className="size-4 flex-none" />{archived ? "Back to chats" : "Archived"}</button>
          <button type="button" aria-haspopup="dialog" disabled={!root} onClick={() => setCleaning(true)} className={cn(ROW, FOOT, "disabled:opacity-50")}><BrushCleaning aria-hidden className="size-4 flex-none" />Clean up…</button>
        </div>
        <TasksToggle onNavigate={onNavigate} />
        {auth && <AuthStatus auth={auth} onSignIn={onSignIn} />}
        <button type="button" onClick={() => dispatchEvent(new Event(SHELL_MENU_EVENT))} className={cn(ROW, "text-muted-foreground lg:hidden")}><Menu aria-hidden className="size-4 flex-none" />Menu</button>
      </div>
      <ConfirmDialog open={ask !== null} destructive title={ask?.title ?? ""} body={ask?.body ?? ""} confirmLabel={ask?.label ?? "Delete"} onCancel={() => setAsk(null)}
        onConfirm={() => { const a = ask; setAsk(null); if (a) (a.op === "delete" ? clean.del : clean.archive)(a.picks); }} />
      <CleanupDialog open={cleaning} root={root?.id} projectName={root?.name} onClose={() => setCleaning(false)} onArchive={clean.cleanStale} onEmpty={clean.emptyTrash} />
    </nav>
  );
}
