import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Archive, BrushCleaning, ChevronDown, ChevronRight, House, ListChecks, Search, SquarePen } from "lucide-react";
import { ArchivedList } from "@/components/workspace.archived.tsx";
import { CleanupDialog } from "@/components/workspace.cleanup.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { ProjectsPane } from "@/components/workspace.projects.tsx";
import { LiveRow, PastRow, ROW } from "@/components/workspace.recents.tsx";
import { SelectionBar } from "@/components/workspace.recents.parts.tsx";
import type { Auth } from "@/components/workspace.signin.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { runContinue } from "@/lib/continue.session.ts";
import { rename, whyOf } from "@/lib/managers.client.ts";
import { plural } from "@/lib/format.ts";
import { rangeIds, toggleIds } from "@/lib/sessions.archive.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { groupRecents } from "@/lib/workspace.model.ts";
import { CHATS_PANEL_ID, useChatsPanel } from "@/lib/workspace.chats.panel.ts";
import { useTeams } from "@/components/managers.persona.ts";
import { managerMarkOf } from "@/lib/workspace.manager.mark.ts";
import { deleteBlock, deleteSummary, KEPT_NOTE } from "@/lib/workspace.chats.clean.ts";
import { useChatCleanup } from "@/lib/workspace.chats.use.ts";
import { isWorking, type ChatLine } from "@/lib/workspace.sidebar.model.ts";
import { clearTitle, duplicateStamps, usePastNames, type ChatPick } from "@/lib/workspace.recents.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { chatTitle, type PastChat, type Recents } from "@/lib/workspace.use.ts";
import { tasksPlace, toggleHref } from "@/lib/tasks.route.ts";
import { TASKS_REGION_ID } from "@/components/tasks.panel.tsx";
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

type Item = { kind: "live"; m: ManagerRow; title: string; at: string | null } | { kind: "past"; o: PastChat; title: string; at: string | null };

/** The rail's bottom line for a sign-in state: text, dot tone, and whether a click opens the sign-in sheet (else the Claude page). */
export const CONNECTION_TEXT = "Claude connected · via custom endpoint";
const CONNECTION_TIP = "Claude Code talks to an API endpoint you set instead of your Claude sign-in. Change it in Settings › Claude Code.";
export function authStatus(auth: Pick<Auth, "view" | "err">): { text: string; dot: string; sheet: boolean; tip?: string } {
  const v = auth.view;
  if (!v) return auth.err ? { text: "Sign-in status unknown", dot: "bg-tone-warning", sheet: false } : { text: "Checking sign-in…", dot: "bg-muted", sheet: false };
  if (v.login.state === "waiting") return { text: "Signing in…", dot: "bg-primary motion-safe:animate-pulse", sheet: true };
  if (v.state === "signed-in") return { text: "Signed in to Claude", dot: "bg-tone-success", sheet: false };
  if (v.state === "connection") return { text: CONNECTION_TEXT, dot: "bg-tone-success", sheet: false, tip: CONNECTION_TIP };
  if (v.state === "signed-out") return { text: "Not signed in · Sign in", dot: "bg-tone-warning", sheet: true };
  if (v.state === "missing") return { text: "Claude Code is not installed", dot: "bg-tone-danger", sheet: true };
  return { text: "Sign-in status unknown", dot: "bg-tone-warning", sheet: false };
}

/** Whether Claude can answer: a click signs in when it cannot, else opens the Claude connection settings. */
function AuthStatus({ auth, onSignIn }: { auth: Pick<Auth, "view" | "err">; onSignIn?: () => void }) {
  const s = authStatus(auth);
  const body = <><span aria-hidden className={cn("size-1.5 flex-none rounded-full", s.dot)} /><span className="min-w-0 flex-1 truncate">{s.text}</span></>;
  return s.sheet && onSignIn
    ? <button type="button" onClick={onSignIn} className={cn(ROW, "text-xs text-foreground")}>{body}</button>
    : s.tip
      ? <Tooltip side="top" content={s.tip} className="w-full"><a href={settingsHref("claude-code")} aria-label={`${s.text}. ${s.tip}`} className={cn(ROW, "text-xs text-muted-foreground")}>{body}</a></Tooltip>
      : <a href={settingsHref("claude-code")} title="Claude connection settings" className={cn(ROW, "text-xs text-muted-foreground")}>{body}</a>;
}

/** Runs a rail action, then reads Recents again. Also after a failure: chats stopped before the error did change. */
export const settle = (run: () => Promise<unknown>, o: { onChanged?: () => void; then?: () => void; onFail: (e: unknown) => void }): Promise<void> =>
  run().then(() => { o.onChanged?.(); o.then?.(); }, (e: unknown) => { o.onFail(e); o.onChanged?.(); });

/** The picked chats among all of Recents, also ones the search hides: the selection bar stays while any is picked. */
export const chosenOf = <T,>(items: readonly T[], picked: ReadonlySet<string>, key: (i: T) => string): T[] => items.filter((i) => picked.has(key(i)));

const keyOf = (i: Item): string => (i.kind === "live" ? i.m.id : i.o.sessionId);
/** What Archive and Delete hand on: an open chat is stopped first, a past one is not (single and bulk alike). An open chat's session is its record id until `/clear` starts another (`sessionId`). */
export const pickOf = (i: Item): ChatPick => (i.kind === "live" ? { id: i.m.id, live: true, sessionId: i.m.sessionId ?? i.m.id, title: i.title } : { id: i.o.sessionId, live: false, sessionId: i.o.sessionId, title: i.title });

interface Ask { op: "archive" | "delete"; title: string; body: string; label: string; picks: ChatPick[] }

const DELETE_BODY = `They leave the list; a chat that is working is kept and named. ${KEPT_NOTE}`;
const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => location.hash;
/** A sidebar sub-row chat (always an open one) as a pick. */
const chatPick = (c: ChatLine): ChatPick => ({ id: c.id, live: true, sessionId: c.sessionId, title: c.title });

/** Why Delete is off for a chat: it has a running turn or running workers, or waits for the owner. Past chats are never blocked. */
const blockOf = (i: Item): string | null => (i.kind === "live" ? deleteBlock({ status: isWorking(i.m) ? "working" : i.m.status }) : null);

/** Left rail: the projects pane (groups, markers, drag and drop; collapses to a strip), then New chat, a chat filter, Recents grouped by day (rename, archive, delete to the trash with Undo, clear, multi-select, Clean up…), Archived, and the Claude sign-in status. */
export function WorkspaceRail({ roots, root, chatId, recents, onNavigate, onChanged, onRootsChanged, auth, onSignIn, onFolder }: Props) {
  const teams = useTeams();
  const panel = useChatsPanel();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [archived, setArchived] = useState(false);
  const pageParams = parseHash(useSyncExternalStore(onHash, hashNow, () => "")).params; // follows hashchange; "" when server-rendered
  const tasksOpen = tasksPlace(pageParams) !== "off";
  useEffect(() => setArchived(false), [root?.id]); // another project opens on its chats, never on the previous project's archive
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
    if (r.ok) { location.hash = workspaceHref(root?.id, r.id); onNavigate(); }
    else setFailure("Could not reopen that chat. It may be open somewhere else.");
  };
  const act = (what: string, run: () => Promise<unknown>, then?: () => void) => {
    setFailure(null);
    void settle(run, { onChanged, then, onFail: (e) => setFailure(`Could not ${what}: ${whyOf(e)}`) });
  };
  const raw: Item[] = [
    ...recents.live.map((m): Item => ({ kind: "live", m, title: chatTitle(m, recents.titles), at: m.lastEventAt ?? m.createdAt })),
    ...recents.past.map((o): Item => ({ kind: "past", o, title: names[o.sessionId] ?? o.title ?? "Earlier chat", at: o.lastTs })),
  ];
  const stamps = duplicateStamps(raw, new Date());
  const items = raw.map((i, n) => ({ ...i, stamp: stamps[n] }));
  const needle = q.trim().toLowerCase();
  const groups = groupRecents(needle ? items.filter((i) => i.title.toLowerCase().includes(needle)) : items, (i) => i.at, new Date());
  const order = groups.flatMap((g) => g.items.map(keyOf));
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
  const blocked = chosen.filter((i) => blockOf(i) !== null);
  return (
    <ProjectsPane chats={panel} roots={roots} root={root} chatId={chatId} managers={recents.all ?? recents.live} terminal={recents.terminal} titleOf={(m) => chatTitle(m, recents.titles)} onNavigate={onNavigate} onFolder={onFolder} onRootsChanged={onRootsChanged}
      onArchiveChat={(c) => clean.archive([chatPick(c)])} onDeleteChat={(c) => setAsk({ op: "delete", title: "Delete this chat?", label: "Delete chat", picks: [chatPick(c)], body: DELETE_BODY })}>
    <nav aria-label="Chats" className="flex h-full min-h-0 w-full flex-col text-foreground">
      <div className="flex h-10 flex-none items-center gap-1 px-2 pt-1">
        <Tooltip side="bottom" content={<span className="flex items-center gap-2">{panel.open ? "Fold chats" : "Show chats"}<kbd className="font-sans text-muted-foreground">⌥H</kbd></span>}>
          <button type="button" aria-label={panel.open ? "Fold chats" : "Show chats"} aria-expanded={panel.open} aria-controls={CHATS_PANEL_ID} aria-keyshortcuts="Alt+H" onClick={panel.toggle}
            className={`inline-flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}>
            {panel.open ? <ChevronDown aria-hidden className="size-4" /> : <ChevronRight aria-hidden className="size-4" />}
          </button>
        </Tooltip>
        <h2 className="min-w-0 flex-1 truncate px-1 text-xs font-medium text-fg-subtle" title={root?.path_display}>{root ? <>Chats in <span className="font-semibold text-foreground">{root.name}</span></> : "Chats"}</h2>
        <Tooltip side="bottom" content={<span className="flex items-center gap-2">New chat<kbd className="font-sans text-muted-foreground">⌘⇧O</kbd></span>}>
          <a href={workspaceHref(root?.id)} onClick={onNavigate} aria-label="New chat" aria-keyshortcuts="Meta+Shift+O"
            className={`inline-flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}>
            <SquarePen aria-hidden className="size-4" />
          </a>
        </Tooltip>
        <Tooltip side="bottom" content="Clean up…">
          <button type="button" aria-label="Clean up chats" aria-haspopup="dialog" disabled={!root} onClick={() => setCleaning(true)}
            className={`inline-flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 max-sm:size-11 ${FOCUS}`}>
            <BrushCleaning aria-hidden className="size-4" />
          </button>
        </Tooltip>
      </div>
      {panel.open && <div className="px-2">
        <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 max-sm:h-11">
          <Search aria-hidden className="size-3.5 flex-none text-muted-foreground" />
          <input type="search" aria-label="Search chats" placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground" />
        </label>
      </div>}
      {panel.open && <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-1 pb-2" onKeyDown={(e) => { if (e.key === "Escape" && picked.size) clearPicks(); }}>
        <h2 className="sr-only">Recents</h2>
        {archived && <ArchivedList key={clean.version} root={root?.id} names={names} query={q} onRestored={() => onChanged?.()} onTrash={(id, title) => clean.del([{ id, live: false, sessionId: id, title }])} />}
        {!archived && !recents.loaded && <div role="status" aria-label="Loading chats" className="flex flex-col gap-1.5 pt-3">{[0, 1, 2, 3].map((i) => <div key={i} className="h-6 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />)}</div>}
        {!archived && recents.loaded && items.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">Your chats will show up here.</p>}
        {!archived && recents.loaded && items.length > 0 && groups.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">No chat matches “{q.trim()}”.</p>}
        {!archived && groups.map((g) => {
          const past = g.items.filter((i) => i.kind === "past");
          return (
            <section key={g.group} aria-label={g.group} className="pt-3">
              <div className="flex items-center justify-between px-2 pb-1">
                <h3 className="text-xs font-medium text-fg-subtle">{g.group}</h3>
                {past.length > 0 && (
                  <button type="button" aria-label={`Clear ${g.group}`} onClick={() => setAsk({ op: "archive", title: clearTitle(past.length, g.group), label: `Clear ${plural(past.length, "chat")}`, picks: past.map(pickOf),
                    body: `They leave Recents. The conversations stay saved on this computer, and you can bring them back from Archived.${past.length < g.items.length ? " Open chats stay where they are." : ""}` })}
                    className={`rounded px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:flex max-sm:h-11 max-sm:items-center ${FOCUS}`}>Clear</button>
                )}
              </div>
              <ul className="flex flex-col gap-px">
                {g.items.map((i) => {
                  const k = keyOf(i);
                  const select = { mode: picked.size > 0, on: picked.has(k), pick: (range: boolean) => pick(k, range) };
                  return i.kind === "live"
                    ? <LiveRow key={k} m={i.m} title={i.title} stamp={i.stamp} mark={managerMarkOf(i.m.agent, teams)} href={workspaceHref(root?.id, i.m.id)} current={i.m.id === chatId} onNavigate={onNavigate} select={select}
                        onRename={(name) => act("rename the chat", () => rename(i.m.id, name))} block={blockOf(i)}
                        onArchive={() => clean.archive([pickOf(i)])} onDelete={() => clean.del([pickOf(i)])} />
                    : <PastRow key={k} title={i.title} stamp={i.stamp} mark={managerMarkOf(i.o.agent, teams)} lastTs={i.o.lastTs} busy={busyId === k} disabled={busyId !== null} select={select} onOpen={() => void resume(i.o)}
                        onRename={(name) => setName(k, name)} onArchive={() => clean.archive([pickOf(i)])} onDelete={() => clean.del([pickOf(i)])} />;
                })}
              </ul>
            </section>
          );
        })}
        {!archived && recents.more && !needle && <button type="button" onClick={recents.loadMore} className={cn(ROW, "mt-1 text-muted-foreground")}>Show more</button>}
        {!archived && chosen.length > 0 && <SelectionBar count={chosen.length} onCancel={clearPicks} onArchive={() => bulkArchive(chosen)} onDelete={() => bulkDelete(chosen)}
          block={blocked.length ? `${plural(blocked.length, "selected chat")} can't be deleted while ${blocked.length === 1 ? "it is" : "they are"} working or waiting for you. Deselect ${blocked.length === 1 ? "it" : "them"}.` : null} />}
        {clean.toast && <UndoToast text={clean.toast.text} onUndo={clean.toast.undo && clean.undo} onClose={clean.dismiss} />}
        {failure && <p role="alert" className="px-2 pt-2 text-xs text-tone-danger-fg">{failure}</p>}
      </div>}
      <div className="flex flex-none flex-col gap-px border-t p-2">
        <button type="button" aria-pressed={archived} onClick={() => { setArchived((a) => !a); clearPicks(); }} className={cn(ROW, "text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground")}>
          <Archive aria-hidden className="size-4 flex-none" />{archived ? "Back to chats" : "Archived"}
        </button>
        {/* A toggle: opens Tasks beside the chat, a second click closes it back to that chat (links, so browser Back works too). */}
        <button type="button" aria-pressed={tasksOpen} aria-controls={tasksOpen ? TASKS_REGION_ID : undefined} onClick={() => { location.hash = toggleHref(pageParams); onNavigate(); }} className={cn(ROW, "text-xs aria-pressed:bg-accent aria-pressed:text-foreground", tasksOpen ? "" : "text-muted-foreground")}>
          <ListChecks aria-hidden className="size-4 flex-none" />Tasks
        </button>
        {auth && <AuthStatus auth={auth} onSignIn={onSignIn} />}
        <a href="#/" className={cn(ROW, "text-muted-foreground lg:hidden")}><House aria-hidden className="size-4 flex-none" />Back to dashboard</a>
      </div>
      <ConfirmDialog open={ask !== null} destructive title={ask?.title ?? ""} body={ask?.body ?? ""} confirmLabel={ask?.label ?? "Delete"} onCancel={() => setAsk(null)}
        onConfirm={() => { const a = ask; setAsk(null); if (a) (a.op === "delete" ? clean.del : clean.archive)(a.picks); }} />
      <CleanupDialog open={cleaning} root={root?.id} projectName={root?.name} onClose={() => setCleaning(false)} onArchive={clean.cleanStale} onEmpty={clean.emptyTrash} />
    </nav>
    </ProjectsPane>
  );
}
