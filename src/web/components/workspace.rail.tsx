import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useKeyEffect } from "@/lib/key.effect.use.ts";
import { Ellipsis, History, Menu, Search, X } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { ChatsEntries } from "@/components/workspace.projects.header.tsx";
import { ChatsRailContext } from "@/lib/workspace.chats.rail.ts";
import { useWide } from "@/lib/workspace.use.ts";
import { SHELL_MENU_EVENT } from "@/components/shell.drawer.tsx";
import { ArchivedList } from "@/components/workspace.archived.tsx";
import { ChatsList, keyOf, type ChatsView, type Item, type LiveItem, type PastItem } from "@/components/workspace.chats.list.tsx";
import { ArchiveOlderDialog } from "@/components/workspace.cleanup.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { FOCUS, ICON_BTN } from "@/components/workspace.header.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { focusChatsToggle, NewChatLink, ProjectsPane } from "@/components/workspace.projects.tsx";
import { ChatsFound } from "@/components/workspace.chats.found.tsx";
import { CHAT_ROW_ATTR, ROW } from "@/components/workspace.recents.tsx";
import { SelectionBar } from "@/components/workspace.recents.parts.tsx";
import type { Auth } from "@/components/workspace.signin.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { cn } from "@/lib/cn.ts";
import { useChatSearch } from "@/lib/chat.search.client.ts";
import { takeEscape } from "@/lib/escape.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { runContinue } from "@/lib/continue.session.ts";
import { rename, whyOf } from "@/lib/managers.client.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { rangeIds, toggleIds } from "@/lib/sessions.archive.ts";
import { groupRecents } from "@/lib/workspace.model.ts";
import { CHATS_PANEL_ID, useChatsPanel, type ChatsPanel } from "@/lib/workspace.chats.panel.ts";
import { useTeams } from "@/components/managers.persona.ts";
import { managerMarkOf } from "@/lib/workspace.manager.mark.ts";
import { deleteSummary, forGoodNote } from "@/lib/workspace.chats.clean.ts";
import { useChatCleanup } from "@/lib/workspace.chats.use.ts";
import { usePastNames, type ChatPick } from "@/lib/workspace.recents.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { chatTitle, type PastChat, type Recents } from "@/lib/workspace.use.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { LatestChats, latestChats } from "@/components/workspace.rail.latest.tsx";
import { AuthStatus, authStatus } from "@/components/workspace.rail.auth.tsx";
import { CompactChats, CompactToggle } from "@/components/workspace.rail.compact.tsx";

const SAY = words(
  {
    reopenFailed: "Could not reopen that chat. It may be open somewhere else.", couldNot: (what: string, why: string) => `Could not ${what}: ${why}`, earlier: "Earlier chat", rename: "rename the chat",
    chats: "Chats", close: "Close chat history", history: "Chat history", more: "Show more", moreMenu: "More", chatsIn: "Chats in ", search: "Search chats",
    loading: "Loading chats", empty: "Your chats will show up here.",
    blocked: (n: number) => `${plural(n, "selected chat")} can't be deleted while ${n === 1 ? "it is" : "they are"} working or waiting for you. Deselect ${n === 1 ? "it" : "them"}.`,
    back: "Back to chats", archived: "Archived", menu: "Menu",
    askTitle: (n: number) => `Delete ${plural(n, "chat")} for good?`, del: "Delete for good", cancel: "Cancel",
  },
  {
    reopenFailed: "Chat itu tidak bisa dibuka lagi. Mungkin sedang terbuka di tempat lain.", couldNot: (what, why) => `Tidak bisa ${what}: ${why}`, earlier: "Chat lama", rename: "mengganti nama chat",
    chats: "Chat", close: "Tutup riwayat chat", history: "Riwayat chat", more: "Tampilkan lagi", moreMenu: "Lainnya", chatsIn: "Chat di ", search: "Cari chat",
    loading: "Memuat chat", empty: "Chat Anda akan muncul di sini.",
    blocked: (n) => `${fmtInt(n)} chat terpilih tidak bisa dihapus selama masih bekerja atau menunggu Anda. Lepas pilihannya.`,
    back: "Kembali ke chat", archived: "Chat arsip", menu: "Menu",
    askTitle: (n) => `Hapus ${fmtInt(n)} chat selamanya?`, del: "Hapus selamanya", cancel: "Tidak jadi",
  },
);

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
export const pickOf = (i: Item): ChatPick => (i.kind === "live" ? { id: i.c.id, live: true, sessionId: i.c.sessionId, title: i.title, busy: i.c.deleteBlock ? true : undefined } : { id: i.o.sessionId, live: false, sessionId: i.o.sessionId, title: i.title });
const blockOf = (i: Item): string | undefined => (i.kind === "live" ? i.c.deleteBlock : undefined);

/** Lines shown of what was said, under the titles that match. */
const SAID_ROWS = 8;
const FOOT = `inline-flex h-11 flex-none items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`;
const SEARCH_ID = "workspace-chats-search";

/** The left column: the projects pane (collapses to a strip), and below it the chats of the project in view. */
export function WorkspaceRail(p: Props) {
  const { root, recents, onNavigate, auth, onSignIn } = p;
  const panel = useChatsPanel();
  const [archived, setArchived] = useState(false);
  const [older, setOlder] = useState(false);
  useKeyEffect(() => setArchived(false), [root?.id]); // another project opens on its chats, never on the previous project's archive
  const phone = usePhone();
  const wide = useWide();
  const showArchive = () => {
    if (!panel.open) panel.toggle();
    setArchived(true);
    requestAnimationFrame(() => document.getElementById(SEARCH_ID)?.focus());
  };
  const pane = (
    <ProjectsPane chats={panel} roots={p.roots} root={root} chatId={p.chatId} managers={recents.all ?? recents.live} terminal={recents.terminal} fresh={recents.fresh} titleOf={chatTitle} onNavigate={onNavigate} onFolder={p.onFolder} onRootsChanged={p.onRootsChanged} onChanged={p.onChanged}
      onArchived={showArchive} onOlder={() => setOlder(true)}
      compactChats={<CompactChats project={root && { name: root.name, path: root.path_display }} newChatHref={workspaceHref(root?.id)} archived={archived} onNavigate={onNavigate} onArchived={() => setArchived(true)} />}>
      {(view) => <ChatsNav {...p} view={view} panel={panel} archived={archived} setArchived={setArchived} onShowArchive={showArchive} older={older} setOlder={setOlder} />}
    </ProjectsPane>
  );
  // The phone's drawer: his latest chats first, then the pane at its full use; a low screen scrolls the two as one.
  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div className={cn("min-h-0 flex-1", phone && "flex flex-col overflow-y-auto")}>
        {phone && <LatestChats chats={latestChats(recents.all ?? recents.live, p.roots, p.chatId)} titleOf={chatTitle} hrefOf={workspaceHref} onNavigate={onNavigate} />}
        <div className={phone ? "min-h-[44rem] flex-1" : "h-full"}>{pane}</div>
      </div>
      {!wide && <RailFoot panel={panel} auth={auth} onSignIn={onSignIn} />}
    </div>
  );
}

/** Under the narrow rail, where there is no status bar: the app menu, the chats toggle, and the sign-in only while it needs him. */
function RailFoot({ panel, auth, onSignIn }: { panel: ChatsPanel } & Pick<Props, "auth" | "onSignIn">) {
  const t = SAY();
  const toggle = () => {
    panel.toggle();
    // A low screen scrolls the drawer: what just opened is brought into view.
    if (!panel.open) requestAnimationFrame(() => document.getElementById(CHATS_PANEL_ID)?.scrollIntoView({ block: "end" }));
  };
  return (
    <div className="flex flex-none items-center gap-1 border-t px-2">
      <button type="button" onClick={() => dispatchEvent(new Event(SHELL_MENU_EVENT))} className={FOOT}><Menu aria-hidden className="size-4 flex-none" />{t.menu}</button>
      <button type="button" data-chats-toggle="" aria-expanded={panel.open} aria-controls={CHATS_PANEL_ID} onClick={toggle} className={cn(FOOT, "aria-expanded:bg-accent aria-expanded:text-foreground")}><History aria-hidden className="size-4 flex-none" />{t.history}</button>
      {auth && authStatus(auth).sheet && <div className="min-w-0 flex-1 [&>*]:h-11"><AuthStatus auth={auth} onSignIn={onSignIn} /></div>}
    </div>
  );
}

interface NavProps extends Props {
  view: ChatsView; panel: ChatsPanel; archived: boolean; setArchived: (on: boolean) => void;
  /** Opens the archive and puts the focus on its search. */ onShowArchive: () => void;
  /** The "Archive older chats…" question is up. */ older: boolean; setOlder: (on: boolean) => void;
}

/** The chats of the project in view: a search and the list (open ones, then earlier ones by date, each with the chat menu; multi-select), or the archive. Closed, it takes no room. */
export function ChatsNav({ root, chatId, recents, onNavigate, onChanged, view, panel, archived, setArchived, onShowArchive, older, setOlder }: NavProps) {
  const t = SAY();
  /** The chats column beside the collapsed strip holds nothing else, so it always shows its list. */
  const column = useContext(ChatsRailContext).collapsed;
  const shown = column || panel.open;
  const reveal = useCallback((el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" }), []);
  const teams = useTeams();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** The picked chats, while "Delete for good" asks about them. */
  const [ask, setAsk] = useState<ChatPick[] | null>(null);
  const anchor = useRef<string | null>(null);
  const { names, setName } = usePastNames();
  const resume = async (o: PastChat) => {
    setBusyId(o.sessionId);
    setFailure(null);
    const r = await runContinue(o);
    setBusyId(null);
    const kept = names[o.sessionId];
    if (r.ok && kept) await rename(r.id, kept).catch((e: unknown) => console.warn(`workspace: reopened chat ${r.id} without its name: ${whyOf(e)}`));
    if (r.ok) { location.hash = workspaceHref(root?.id, r.id); setQ(""); onNavigate(); }
    else setFailure(SAY().reopenFailed);
  };
  const act = (what: string, run: () => Promise<unknown>, then?: () => void) => {
    setFailure(null);
    void settle(run, { onChanged, then, onFail: (e) => setFailure(SAY().couldNot(what, whyOf(e))) });
  };
  const live = view.lines.map((c): LiveItem => ({ kind: "live", c, title: c.title, at: c.at }));
  const past = recents.past.map((o): PastItem => ({ kind: "past", o, title: names[o.sessionId] ?? o.title ?? t.earlier, at: o.lastTs }));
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
  const archive = (list: Item[]) => clean.archive(list.map((i) => ({ ...pickOf(i), name: i.kind === "live" ? recents.live.find((m) => m.id === i.c.id)?.name : undefined })));
  const blocked = chosen.filter((i) => blockOf(i) !== undefined);
  useEffect(clearPicks, [archived]);
  const outcome = <>
    {clean.toast && <UndoToast toast={clean.toast} onUndo={clean.toast.undo && clean.undo} onClose={clean.dismiss} />}
    {failure && <p role="alert" className="px-2 pt-2 text-xs text-tone-danger-fg">{failure}</p>}
  </>;
  return (
    <nav aria-label={t.chats} className={cn("flex w-full flex-col text-foreground", shown ? "h-full min-h-0" : "flex-none")}>
      {shown && <div className="flex h-10 flex-none items-center gap-1 px-2 pt-1 max-sm:h-12">
        {!column && (
          <IconButton label={t.close} keyId="chats" aria-expanded aria-controls={CHATS_PANEL_ID} className="size-8 max-sm:size-11"
            onClick={(e) => { panel.toggle(); if (e.detail === 0) focusChatsToggle(); }}><X aria-hidden className="size-4" /></IconButton>
        )}
        <h2 className="flex min-w-0 flex-1 px-1 text-xs font-medium text-fg-subtle" title={root?.path_display}>{root ? <><span className="sr-only">{t.chatsIn}</span><ProjectName name={root.name} title={root.path_display} className="text-sm font-semibold text-foreground" /></> : <span className="truncate">{t.chats}</span>}</h2>
        {/* Beside the collapsed strip there is no Projects heading and no "…" above: the column has both. */}
        {column && <>
          <NewChatLink root={root} onNavigate={onNavigate} className="h-8 max-sm:h-11" />
          <Popover align="end" label={t.moreMenu} trigger={(tr) => (
            <button type="button" aria-haspopup="menu" aria-label={t.moreMenu} {...tr} className={cn(ICON_BTN, "size-8 max-sm:size-11")}><Ellipsis aria-hidden className="size-4" /></button>
          )}>
            <div role="menu" aria-label={t.moreMenu} className="w-64 max-w-full py-1"><ChatsEntries onArchived={onShowArchive} onOlder={view.editable ? () => setOlder(true) : undefined} olderOff={!root} /></div>
          </Popover>
        </>}
        <CompactToggle />
      </div>}
      {shown && archived && <div className="flex flex-none items-center gap-2 px-3">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{t.archived}</span>
        <button type="button" onClick={() => setArchived(false)} className={`h-7 flex-none rounded-md border px-2 text-xs font-medium hover:bg-accent max-sm:h-11 ${FOCUS}`}>{t.back}</button>
      </div>}
      {shown && <div className="px-2 pt-1">
        <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 max-sm:h-11">
          <Search aria-hidden className="size-3.5 flex-none text-muted-foreground" />
          <input id={SEARCH_ID} type="search" aria-label={t.search} placeholder={t.search} value={q} onChange={(e) => { eager.current = false; setQ(e.target.value); }} onKeyDown={(e) => {
            if (e.key === "Escape" && q) { e.preventDefault(); setQ(""); }
            else if (e.key === "Enter" && needle && !e.nativeEvent.isComposing) { e.preventDefault(); if (!openFirst()) eager.current = said.busy; }
          }} className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground" />
        </label>
      </div>}
      {shown && <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2" onKeyDown={(e) => { if (picked.size && takeEscape(e)) clearPicks(); }}>
        {archived && <ArchivedList key={clean.version} root={root?.id} projectName={root?.name} names={names} query={q} editable={view.editable} onRestored={() => onChanged?.()} onDelete={(id, title) => clean.del([{ id, live: false, sessionId: id, title }])} onDeleteAll={clean.deleteAllArchived} />}
        {!archived && !recents.loaded && <div role="status" aria-label={t.loading} className="flex flex-col gap-1.5 pt-3">{[0, 1, 2, 3].map((i) => <div key={i} className="h-6 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />)}</div>}
        {!archived && recents.loaded && items.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">{t.empty}</p>}
        {!archived && (
          <ChatsList view={view} open={open} past={groups} hrefOf={(id) => workspaceHref(root?.id, id)} chatId={chatId} onNavigate={opened} busyId={busyId} byOf={(o) => managerMarkOf(o.agent, teams)?.label}
            selectOf={(k) => ({ mode: picked.size > 0, on: picked.has(k), pick: (range) => pick(k, range) })} onOpenPast={(o) => void resume(o)}
            onRename={(i, name) => (i.kind === "live" ? act(t.rename,() => rename(i.c.id, name)) : setName(i.o.sessionId, name))} onArchive={(i) => archive([i])} onDelete={(i) => clean.del([pickOf(i)])} onArchiveAll={archive} onForgot={onChanged} />
        )}
        {!archived && needle && <ChatsFound query={q.trim()} found={said} titles={open.length + groups.length > 0} names={names} onOpen={opened} />}
        {!archived && recents.more && !needle && <button type="button" onClick={recents.loadMore} className={cn(ROW, "mt-1 text-muted-foreground")}>{t.more}</button>}
        {!archived && chosen.length > 0 && <SelectionBar count={chosen.length} onCancel={clearPicks} onArchive={() => archive(chosen)} onDelete={() => setAsk(chosen.map(pickOf))}
          block={blocked.length ? t.blocked(blocked.length) : null} />}
        {outcome}
      </div>}
      {/* A closed panel takes no room, but what an action from "…" leaves is still told, with its Undo. */}
      {/* The toast floats elsewhere: only a failure line needs a box here. */}
      {!shown && (clean.toast || failure) && <div ref={reveal} className={failure ? "px-2 pb-2" : "contents"}>{outcome}</div>}
      <ConfirmDialog open={ask !== null} destructive title={t.askTitle(ask?.length ?? 0)} body={`${deleteSummary(ask ?? [])} ${forGoodNote()}`} confirmLabel={t.del} cancelLabel={t.cancel} onCancel={() => setAsk(null)}
        onConfirm={() => { const picks = ask; setAsk(null); if (picks) clean.del(picks); }} />
      <ArchiveOlderDialog open={older} root={root?.id} projectName={root?.name} names={names} onClose={() => setOlder(false)} onArchive={clean.archiveOlder} />
    </nav>
  );
}
