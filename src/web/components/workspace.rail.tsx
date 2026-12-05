import { useRef, useState } from "react";
import { Archive, Check, ChevronsUpDown, FolderOpen, FolderPlus, House, Search, SquarePen } from "lucide-react";
import { ArchivedList } from "@/components/workspace.archived.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { OpenFolderButton } from "@/components/workspace.open.folder.tsx";
import { LiveRow, PastRow, ROW } from "@/components/workspace.recents.tsx";
import { SelectionBar } from "@/components/workspace.recents.parts.tsx";
import type { Auth } from "@/components/workspace.signin.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { runContinue } from "@/lib/continue.session.ts";
import { rename, whyOf } from "@/lib/managers.client.ts";
import { hasNativeBridge } from "@/lib/native.bridge.ts";
import { plural } from "@/lib/format.ts";
import { rangeIds, toggleIds } from "@/lib/sessions.archive.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { groupRecents } from "@/lib/workspace.model.ts";
import { isTeamAgent } from "@/lib/workspace.hero.ts";
import { clearTitle, duplicateStamps, removeChats, usePastNames, type ChatPick } from "@/lib/workspace.recents.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { chatTitle, type PastChat, type Recents } from "@/lib/workspace.use.ts";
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
  /** Claude sign-in state for the status at the bottom; absent: the status is not shown. */
  auth?: Pick<Auth, "view" | "err">;
  /** Opens the sign-in sheet (signed out, signing in, or Claude Code missing). */
  onSignIn?: () => void;
  /** Opens a folder dialog (absent in a read-only dashboard). */
  onFolder?: (kind: FolderDialogKind) => void;
}

const MENU_ROW = "flex min-h-11 w-full items-center gap-2 px-3 text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover disabled:opacity-60 sm:min-h-9";

type Item = { kind: "live"; m: ManagerRow; title: string; at: string | null } | { kind: "past"; o: PastChat; title: string; at: string | null };

/** Project picker with a filter box: a combobox over the known projects. */
function ProjectSwitcher({ roots, root, onNavigate, onFolder }: Pick<Props, "roots" | "root" | "onNavigate" | "onFolder">) {
  const [q, setQ] = useState("");
  const shown = roots.filter((r) => `${r.name} ${r.path_display}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Popover label="Switch project" trigger={(p) => (
      <button type="button" aria-haspopup="dialog" aria-label={`Project: ${root?.name ?? "none"}`} {...p} className={cn(ROW, "flex-1 font-medium aria-expanded:bg-accent")}>
        <FolderOpen aria-hidden className="size-4 flex-none text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{root?.name ?? "No project"}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 flex-none text-muted-foreground" />
      </button>
    )}>
      <div className="w-72">
        <div className="flex items-center gap-2 border-b px-3">
          <Search aria-hidden className="size-4 flex-none text-muted-foreground" />
          <input type="search" aria-label="Find a project" placeholder="Find a project" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground max-sm:h-11" />
        </div>
        <div role="menu" aria-label="Projects" className="max-h-80 overflow-y-auto py-1">
          {shown.map((r) => (
            <a key={r.id} role="menuitemradio" aria-checked={r.id === root?.id} href={workspaceHref(r.id)} onClick={onNavigate} className="flex min-h-11 flex-col justify-center gap-0.5 px-3 py-1.5 text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover sm:min-h-9">
              <span className="flex items-center gap-2"><span className="flex-1 truncate">{r.name}</span>{r.id === root?.id && <Check aria-hidden className="size-4" />}</span>
              <span className="truncate text-xs text-muted-foreground">{r.path_display}</span>
            </a>
          ))}
          {shown.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">{roots.length === 0 ? "No projects yet" : "No matching project"}</p>}
        </div>
        {onFolder && (
          <div className="border-t py-1">
            {hasNativeBridge()
              ? <OpenFolderButton onDone={onNavigate} className={MENU_ROW}><FolderOpen aria-hidden className="size-4 text-muted-foreground" />Open folder…</OpenFolderButton>
              : <button type="button" onClick={() => { onNavigate(); onFolder("open"); }} className={MENU_ROW}><FolderOpen aria-hidden className="size-4 text-muted-foreground" />Open folder…<kbd className="ml-auto font-sans text-xs text-muted-foreground">⌘O</kbd></button>}
            <button type="button" onClick={() => { onNavigate(); onFolder("new"); }} className={MENU_ROW}><FolderPlus aria-hidden className="size-4 text-muted-foreground" />New project…</button>
          </div>
        )}
      </div>
    </Popover>
  );
}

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
/** What Delete hands to `removeChats`: an open chat is stopped and archived, a past one archived (single and bulk alike). */
export const pickOf = (i: Item): ChatPick => (i.kind === "live" ? { id: i.m.id, live: true, sessionId: i.m.sessionId ?? null, title: i.title } : { id: i.o.sessionId, live: false, sessionId: i.o.sessionId, title: i.title });

interface Ask { title: string; body: string; label: string; picks: ChatPick[] }

/** Left rail: project switcher and New chat, a chat filter, Recents grouped by day (rename, delete, clear, multi-select), Archived, and the Claude sign-in status. */
export function WorkspaceRail({ roots, root, chatId, recents, onNavigate, onChanged, auth, onSignIn, onFolder }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [archived, setArchived] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<Ask | null>(null);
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
  const remove = (list: ChatPick[]) => act("delete the chats", () => removeChats(list), () => {
    clearPicks();
    if (list.some((p) => p.id === chatId)) location.hash = workspaceHref(root?.id);
  });
  const confirmRemove = (title: string, list: Item[]) => setAsk({ title, label: "Delete", picks: list.map(pickOf),
    body: `They leave Recents${list.some((i) => i.kind === "live") ? " and Claude stops working on any that are open" : ""}. The conversations stay saved on this computer, and you can bring them back from Archived.` });
  return (
    <nav aria-label="Chats" className="flex h-full min-h-0 w-full flex-col text-foreground">
      <div className="flex h-12 flex-none items-center gap-1 border-b px-2 max-lg:pr-14">
        <ProjectSwitcher roots={roots} root={root} onNavigate={onNavigate} onFolder={onFolder} />
        <Tooltip side="bottom" content={<span className="flex items-center gap-2">New chat<kbd className="font-sans text-muted-foreground">⌘⇧O</kbd></span>}>
          <a href={workspaceHref(root?.id)} onClick={onNavigate} aria-label="New chat" aria-keyshortcuts="Meta+Shift+O"
            className={`inline-flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}>
            <SquarePen aria-hidden className="size-4" />
          </a>
        </Tooltip>
      </div>
      <div className="px-2 pt-2">
        <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 max-sm:h-11">
          <Search aria-hidden className="size-3.5 flex-none text-muted-foreground" />
          <input type="search" aria-label="Search chats" placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground" />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-1 pb-2" onKeyDown={(e) => { if (e.key === "Escape" && picked.size) clearPicks(); }}>
        <h2 className="sr-only">Recents</h2>
        {archived && <ArchivedList root={root?.id} names={names} query={q} onRestored={() => onChanged?.()} />}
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
                  <button type="button" aria-label={`Clear ${g.group}`} onClick={() => setAsk({ title: clearTitle(past.length, g.group), label: `Clear ${plural(past.length, "chat")}`, picks: past.map(pickOf),
                    body: `They leave Recents. The conversations stay saved on this computer, and you can bring them back from Archived.${past.length < g.items.length ? " Open chats stay where they are." : ""}` })}
                    className={`rounded px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:flex max-sm:h-11 max-sm:items-center ${FOCUS}`}>Clear</button>
                )}
              </div>
              <ul className="flex flex-col gap-px">
                {g.items.map((i) => {
                  const k = keyOf(i);
                  const select = { mode: picked.size > 0, on: picked.has(k), pick: (range: boolean) => pick(k, range) };
                  return i.kind === "live"
                    ? <LiveRow key={k} m={i.m} title={i.title} stamp={i.stamp} team={isTeamAgent(i.m.agent)} href={workspaceHref(root?.id, i.m.id)} current={i.m.id === chatId} onNavigate={onNavigate} select={select}
                        onRename={(name) => act("rename the chat", () => rename(i.m.id, name))}
                        onDelete={() => remove([pickOf(i)])} />
                    : <PastRow key={k} title={i.title} stamp={i.stamp} team={isTeamAgent(i.o.agent)} lastTs={i.o.lastTs} busy={busyId === k} disabled={busyId !== null} select={select} onOpen={() => void resume(i.o)}
                        onRename={(name) => setName(k, name)} onDelete={() => remove([pickOf(i)])} />;
                })}
              </ul>
            </section>
          );
        })}
        {!archived && recents.more && !needle && <button type="button" onClick={recents.loadMore} className={cn(ROW, "mt-1 text-muted-foreground")}>Show more</button>}
        {!archived && chosen.length > 0 && <SelectionBar count={chosen.length} onCancel={clearPicks} onDelete={() => confirmRemove(`Delete ${plural(chosen.length, "chat")}?`, chosen)} />}
        {failure && <p role="alert" className="px-2 pt-2 text-xs text-tone-danger-fg">{failure}</p>}
      </div>
      <div className="flex flex-none flex-col gap-px border-t p-2">
        <button type="button" aria-pressed={archived} onClick={() => { setArchived((a) => !a); clearPicks(); }} className={cn(ROW, "text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground")}>
          <Archive aria-hidden className="size-4 flex-none" />{archived ? "Back to chats" : "Archived"}
        </button>
        {auth && <AuthStatus auth={auth} onSignIn={onSignIn} />}
        <a href="#/" className={cn(ROW, "text-muted-foreground lg:hidden")}><House aria-hidden className="size-4 flex-none" />Back to dashboard</a>
      </div>
      <ConfirmDialog open={ask !== null} destructive title={ask?.title ?? ""} body={ask?.body ?? ""} confirmLabel={ask?.label ?? "Delete"} onCancel={() => setAsk(null)}
        onConfirm={() => { const a = ask; setAsk(null); if (a) remove(a.picks); }} />
    </nav>
  );
}
