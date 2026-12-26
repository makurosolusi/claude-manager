import { words } from "../../lang/lang.ts";
import { chatState, factsOfRow, type WorkView } from "../../board/work.state.ts";
import { MANAGER_AGENT } from "../../managers/manager.kind.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { GitChip } from "../../server/workspace.git.ts";
import type { SidebarDoc, SidebarGroup } from "../../server/workspace.sidebar.types.ts";
import { isCentralRow } from "./central.ts";
import { callNameOf } from "./manager.callname.ts";
import { fmtDuration } from "./format.ts";
import { deleteBlock } from "./workspace.chats.clean.ts";
import { isTeamAgent } from "./workspace.hero.ts";
import { isUnread } from "./workspace.sidebar.ops.ts";
import type { WorkspaceRoot } from "./workspace.client.ts";

// The projects sidebar as rows: groups → projects (worktrees folded under their main checkout), each with its live chats (the
// chat list shows those of the open project), the state markers aggregated upward, plus the attention inbox. Pure, so the
// rail, the collapsed strip and tests share it.

/** Manual: the owner's order (drag, Move up/down); Newest: by last activity, for as long as he keeps it; Name: alphabetical. */
export type SortMode = "manual" | "newest" | "name";
export type StatusFilter = "working" | "needs" | "failed" | "idle";
export interface Filters { status: StatusFilter[]; group: string | null; /** Hide projects idle longer than this many days; null = show all. */ idleDays: number | null }
export const NO_FILTERS: Filters = { status: [], group: null, idleDays: null };
const DAY_MS = 86_400_000;
/** Projects without activity for this many days fold into "Others". */
export const OTHERS_IDLE_DAYS = 14;
/** Temp and missing projects idle longer than this drop out of the sidebar (nothing on disk is touched). */
export const TEMP_IDLE_DAYS = 7;

/** What a row (or group header, or strip icon) signals. */
export interface Markers { working: boolean; needs: boolean; failed: boolean; unread: boolean }
export interface ChatLine {
  id: string; /** The Claude session the chat is stored under (differs from `id` after /clear). */ sessionId: string; title: string; /** What it does now (board/work.state.ts). */ state: WorkView; model?: string; at: string | null; unread: boolean; pinned: boolean;
  /** Why it cannot be deleted right now, by the host's own status; absent when it can. */ deleteBlock?: string;
  /** When the chat was created (its stable sort key); null for a terminal session. */ created: string | null;
  /** A session running in the owner's own terminal (read-only here); `bots` are its running workers' types. */
  terminal?: true; bots?: string[];
  /** The main agent of the chat when a manager runs it (`manager`, `<division>-manager`); absent for plain Claude. */
  agent?: string;
  /** The manager's call name and animal id, shown as its face in the row. */
  call?: string; animal?: string;
}
export interface ProjectNode {
  root: WorkspaceRoot; group: string | null; pinned: boolean; markers: Markers; chats: ChatLine[];
  /** Latest activity: a live chat's last event, else the last recorded request. */
  at: string | null; git: GitChip | null; costToday: number; live: boolean; worktrees: ProjectNode[];
  /** Worktrees folded under this project that the owner hid ("Hide from sidebar"); the project menu shows them again. */
  hiddenWorktrees: string[];
  /** The hidden worktrees themselves: their chats still count in this row's markers, the group and the bell. */
  hiddenNodes: ProjectNode[];
  /** What the folder is (`GET /api/workspace/roots`); temp and missing ones live in the "Temporary & removed" group. */
  kind: NonNullable<WorkspaceRoot["kind"]>;
  /** A parent made up for worktrees whose main repo is not in the project list ("not opened"): it opens its newest worktree and has no menu. */
  synthetic?: true;
  /** Nothing happened here for OTHERS_IDLE_DAYS and nothing asks for him: the row folds into "Others". Never set while he searches or filters. */
  quiet?: true;
}
export interface GroupNode { group: SidebarGroup | null; projects: ProjectNode[]; markers: Markers; count: number }
export interface AttentionItem { chat: string; root: string; project: string; title: string; kind: "needs" | "done"; at: string | null }
export interface SidebarModel {
  groups: GroupNode[]; flat: ProjectNode[]; attention: AttentionItem[]; total: number;
  /** Every listed folder, whatever the search and the filters hide: the chat list of the open project reads it. */
  all: ProjectNode[];
  /** Temp and missing projects still worth listing (recent, or with a chat running), by name; empty while searching. */
  temp: ProjectNode[];
}

export interface ModelInput {
  roots: readonly WorkspaceRoot[]; doc: SidebarDoc; managers: readonly ManagerRow[]; titleOf: (m: ManagerRow) => string;
  /** Sessions outside the host (GET /api/managers `others`): live ones in the owner's terminal. */
  terminal?: readonly OutsideSession[];
  git?: Readonly<Record<string, GitChip | null>>; cost?: Readonly<Record<string, number>>; lastActive?: Readonly<Record<string, string | null>>;
  /** `lastActive` was read: only then can a project count as left alone. */ known?: boolean;
  sort: SortMode; filters: Filters; query: string; now: number;
}

/** What a chat does now: the host's word for it, else what the row's own facts say (an older host). */
export const stateOfRow = (m: ManagerRow): WorkView => m.board?.state ?? chatState(factsOfRow(m));
export const isWorking = (m: ManagerRow): boolean => stateOfRow(m).state === "working";
const latest = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
export const anyOf = (list: readonly Markers[]): Markers => ({ working: list.some((m) => m.working), needs: list.some((m) => m.needs), failed: list.some((m) => m.failed), unread: list.some((m) => m.unread) });
const markersOf = (chats: readonly ChatLine[]): Markers => {
  const has = (s: WorkView["state"]) => chats.some((c) => c.state.state === s);
  return { working: has("working"), needs: has("waiting"), failed: has("failed"), unread: chats.some((c) => c.unread) };
};

/** The project a chat belongs to: the deepest root its folder is in (a worktree inside a repo goes to the worktree). */
export function ownerOf(cwd: string, roots: readonly WorkspaceRoot[]): WorkspaceRoot | undefined {
  let best: WorkspaceRoot | undefined;
  for (const r of roots) if ((cwd === r.id || cwd.startsWith(`${r.id}/`)) && (!best || r.id.length > best.id.length)) best = r;
  return best;
}

/** Case-insensitive match of the project search, on name (the alias when set) and path (which ends in the folder name). */
export const matches = (r: WorkspaceRoot, q: string): boolean => !q || `${r.name}\n${r.path_display}`.toLowerCase().includes(q.toLowerCase());

/** Chat ids of terminal sessions carry this prefix, so the page opens the read-only view instead of a Workspace chat. */
export const TERMINAL_PREFIX = "term:";
export const terminalChatId = (sessionId: string): string => `${TERMINAL_PREFIX}${sessionId}`;
/** The session id of a terminal chat id, else null. */
export const terminalSessionOf = (chatId: string | undefined): string | null => (chatId?.startsWith(TERMINAL_PREFIX) ? chatId.slice(TERMINAL_PREFIX.length) : null);
const SAY = words(
  {
    untitled: "Terminal session", now: "now", weeks: (n: number) => `${n}w`,
    busy: (n: number) => `${n === 1 ? "A chat is" : `${n} chats are`} running here (a chat or its helpers). Stop ${n === 1 ? "it" : "them"} first.`,
  },
  { untitled: "Sesi terminal", now: "baru saja", weeks: (n) => `${n} mgg`, busy: (n) => `${n} chat masih berjalan di sini (chat atau helper-nya). Hentikan dulu.` },
);
/** Shown when a terminal session has no title or summary yet (the chat page's copy; the rows here follow the language in use). */
export const TERMINAL_UNTITLED = SAY("en").untitled;

/** A terminal session as a chat row: its process says what it does (a permission prompt, a turn, workers), else it is idle with its time. */
export function terminalLine(o: OutsideSession): ChatLine {
  const at = o.lastTs ? Date.parse(o.lastTs) : null;
  const state = chatState({
    status: "waiting", exit: null, turnOpen: o.status === "busy", workers: o.workers, shells: 0, budgetPaused: false, ownerStopped: false, asks: 0, lastEventAt: at,
    approvals: o.status === "waiting" ? [{ kind: "tool", at: at ?? 0 }] : [],
  });
  return { id: terminalChatId(o.sessionId), sessionId: o.sessionId, title: o.title ?? SAY().untitled, state, at: o.lastTs, created: null, unread: false, pinned: false, terminal: true, bots: o.bots ?? [], ...(o.kind === "manager" ? { agent: isTeamAgent(o.mainAgent) ? o.mainAgent! : MANAGER_AGENT } : {}) };
}

/** Newest first: what works now counts as now (its events must not shuffle the rows), then the last activity, then a key that never changes. */
type Dated = { working: boolean; at: string | null; key: string };
const newestFirst = (a: Dated, b: Dated): number =>
  Number(b.working) - Number(a.working) || (a.working ? 0 : (b.at ?? "").localeCompare(a.at ?? "")) || a.key.localeCompare(b.key);
const datedChat = (c: ChatLine): Dated => ({ working: c.state.state === "working", at: c.at, key: c.id });

/**
 * Chat order, pinned first. Newest: by activity. Else stable, never by status or activity (those are markers): chats the owner
 * has not placed yet, newest created first (a new chat shows on top), then the owner's order. Ties fall back to the id.
 */
function chatSorter(order: readonly string[] | undefined, sort: SortMode): (a: ChatLine, b: ChatLine) => number {
  const pinned = (a: ChatLine, b: ChatLine) => Number(b.pinned) - Number(a.pinned);
  if (sort === "newest") return (a, b) => pinned(a, b) || newestFirst(datedChat(a), datedChat(b));
  const rank = new Map((order ?? []).map((id, n) => [id, n]));
  const placed = (c: ChatLine) => rank.get(c.id) ?? -1;
  return (a, b) => pinned(a, b) || placed(a) - placed(b)
    || (placed(a) < 0 ? (b.created ?? "").localeCompare(a.created ?? "") : 0) || a.id.localeCompare(b.id);
}
const statusOf = (m: Markers): StatusFilter => (m.needs ? "needs" : m.failed ? "failed" : m.working ? "working" : "idle");

function chatLine(m: ManagerRow, i: ModelInput): ChatLine {
  const state = stateOfRow(m);
  const working = state.state === "working";
  const block = deleteBlock({ status: working ? "working" : m.status });
  return {
    id: m.id, sessionId: m.sessionId ?? m.id, title: i.titleOf(m), state, model: m.model, at: m.lastEventAt ?? m.createdAt, created: m.createdAt,
    unread: !working && isUnread(i.doc, m.id, m.lastEventAt), pinned: i.doc.pinnedChats.includes(m.id), agent: m.agent, ...(block ? { deleteBlock: block } : {}),
    ...(m.callName && m.animal ? { call: callNameOf(m), animal: m.animal } : {}),
  };
}

function projectNode(r: WorkspaceRoot, chats: readonly ManagerRow[], terms: readonly OutsideSession[], i: ModelInput): ProjectNode {
  const lines = [...chats.map((m) => chatLine(m, i)), ...terms.map(terminalLine)].sort(chatSorter(i.doc.chatOrder[r.id], i.sort));
  const at = lines.reduce<string | null>((a, c) => latest(a, c.at), i.lastActive?.[r.id] ?? null);
  return {
    root: r, group: i.doc.member[r.id] ?? null, pinned: i.doc.pins.includes(r.id), markers: markersOf(lines), chats: lines, at,
    git: i.git?.[r.id] ?? null, costToday: i.cost?.[r.id] ?? 0, live: chats.length + terms.length > 0 || !!r.manager, worktrees: [], hiddenWorktrees: [], hiddenNodes: [], kind: r.kind ?? "repo",
  };
}

/** The stable key of rows the owner has not placed (projects, worktrees, temp folders): the name, then the path. */
const byName = (a: ProjectNode, b: ProjectNode) => a.root.name.localeCompare(b.root.name) || a.root.id.localeCompare(b.root.id);

function sorter(i: ModelInput): (a: ProjectNode, b: ProjectNode) => number {
  const rank = new Map(i.doc.order.map((p, n) => [p, n]));
  const dated = (n: ProjectNode): Dated => ({ working: familyOf(n).some((x) => x.markers.working), at: activityOf(n), key: `${n.root.name}\n${n.root.id}` });
  const byMode = i.sort === "name" ? byName : i.sort === "newest" ? (a: ProjectNode, b: ProjectNode) => newestFirst(dated(a), dated(b))
    : (a: ProjectNode, b: ProjectNode) => (rank.get(a.root.id) ?? Infinity) - (rank.get(b.root.id) ?? Infinity) || byName(a, b);
  return (a, b) => Number(b.pinned) - Number(a.pinned) || byMode(a, b);
}

/** A project with its worktrees, hidden ones included (hiding a row never hides its chats' state). */
export const familyOf = (n: ProjectNode): ProjectNode[] => [n, ...n.worktrees, ...n.hiddenNodes];
/** The last activity in a project or any of its worktrees. */
const activityOf = (n: ProjectNode): string | null => familyOf(n).reduce<string | null>((a, x) => latest(a, x.at), null);
/** The states of every chat of a project and its worktrees: what its row says. */
export const statesOf = (n: ProjectNode): WorkView[] => familyOf(n).flatMap((x) => x.chats.map((c) => c.state));
/** Something works, waits, failed or is unread there. */
export const isLoud = (n: ProjectNode): boolean => familyOf(n).some((x) => x.markers.working || x.markers.needs || x.markers.failed || x.markers.unread);

/** Left alone for OTHERS_IDLE_DAYS (opening the folder counts as activity), not pinned, and nothing there asks for him. */
function isQuiet(n: ProjectNode, i: ModelInput): boolean {
  if (!i.known || i.query || filterCount(i.filters) || n.pinned || isLoud(n)) return false;
  const at = latest(activityOf(n), n.root.openedAt ?? null);
  return !at || i.now - Date.parse(at) > OTHERS_IDLE_DAYS * DAY_MS;
}

/**
 * The row for a project id in this model (a worktree too), else undefined. The model is rebuilt on every render, so a menu
 * opened from an earlier render must look its row up by id: the object it was opened with is no longer in the model.
 */
export const nodeById = (m: SidebarModel, id: string): ProjectNode | undefined => [...m.flat, ...m.temp].flatMap(familyOf).find((n) => n.root.id === id);
/**
 * The open chats of a project, as its chat list shows them: its own in their order, then those of folders inside it that are
 * projects of their own; pinned ones first. Central is not among them: it has its own row on top.
 */
export function chatsUnder(m: SidebarModel, project: string | undefined, sort: SortMode): ChatLine[] {
  if (!project) return [];
  const nodes = [...m.all.filter((n) => n.root.id === project), ...m.all.filter((n) => n.root.id.startsWith(`${project}/`))];
  const lines = nodes.flatMap((n) => n.chats).filter((c) => !isCentralRow({ agent: c.agent }));
  if (nodes.length < 2) return lines;
  return lines.sort(sort === "newest" ? chatSorter(undefined, sort) : (a, b) => Number(b.pinned) - Number(a.pinned));
}

/** Why a project cannot be removed from the Workspace right now (a chat or worker is running in it or its worktrees), else null. */
export function removeProjectBlock(n: ProjectNode): string | null {
  const busy = statesOf(n).filter((s) => s.state === "working").length;
  return busy ? SAY().busy(busy) : null;
}

function keep(n: ProjectNode, i: ModelInput): boolean {
  const all = anyOf(familyOf(n).map((x) => x.markers));
  if (i.filters.status.length && !i.filters.status.includes(statusOf(all))) return false;
  if (i.filters.idleDays !== null && statusOf(all) === "idle" && !n.pinned && (!n.at || i.now - Date.parse(n.at) > i.filters.idleDays * DAY_MS)) return false;
  return matches(n.root, i.query) || n.worktrees.some((w) => matches(w.root, i.query));
}

/**
 * A folder for every chat that is in no listed project (taken off the list, or never on it), so the chat stays in sight: in
 * "Temporary & removed". Central has its own row; before the list was read nothing can be told.
 */
function strayRoots(i: ModelInput, listed: readonly WorkspaceRoot[]): WorkspaceRoot[] {
  if (!i.roots.length) return [];
  const out = new Map<string, WorkspaceRoot>();
  const folders = [...i.managers.filter((m) => !isCentralRow(m)).map((m) => m.cwd), ...(i.terminal ?? []).flatMap((o) => (o.cwd ? [o.cwd] : []))];
  for (const cwd of folders) {
    if (ownerOf(cwd, listed)) continue;
    const off = i.doc.removed.filter((p) => cwd === p || cwd.startsWith(`${p}/`)).sort((a, b) => b.length - a.length)[0];
    const id = off ?? cwd;
    const was = i.roots.find((r) => r.id === id);
    out.set(id, { ...(was ?? { id, name: id.slice(id.lastIndexOf("/") + 1) || id, path_display: id }), kind: "temp" });
  }
  return [...out.values()];
}

/** Builds the sidebar: groups in the owner's order then Ungrouped, each sorted (pinned first), filtered and searched. */
export function buildSidebar(input: ModelInput): SidebarModel {
  // The roots list is read once per page load, so a project removed since is still in it: the doc's `removed` list hides it at once (the server filters the same list on the next read).
  const removed = new Set(input.doc.removed);
  const listed = input.roots.filter((r) => !removed.has(r.id));
  const strays = strayRoots(input, listed);
  const i: ModelInput = removed.size || strays.length ? { ...input, roots: [...listed, ...strays] } : input;
  const byRoot = new Map<string, ManagerRow[]>();
  for (const m of i.managers) {
    const r = ownerOf(m.cwd, i.roots);
    if (r) byRoot.set(r.id, [...(byRoot.get(r.id) ?? []), m]);
  }
  // A session the host holds is its Workspace chat already: never listed twice.
  const held = new Set(i.managers.flatMap((m) => [m.id, m.sessionId ?? m.id]));
  const termsOf = new Map<string, OutsideSession[]>();
  for (const o of i.terminal ?? []) {
    const r = o.cwd && !held.has(o.sessionId) ? ownerOf(o.cwd, i.roots) : undefined;
    if (r) termsOf.set(r.id, [...(termsOf.get(r.id) ?? []), o]);
  }
  const nodes = new Map(i.roots.map((r) => [r.id, projectNode(i.doc.alias[r.id] ? { ...r, name: i.doc.alias[r.id]! } : r, byRoot.get(r.id) ?? [], termsOf.get(r.id) ?? [], i)]));
  const all = [...nodes.values()];
  // A linked worktree folds under its main checkout when that is listed too.
  for (const n of nodes.values()) {
    const main = n.git && !n.git.main && n.git.repo ? nodes.get(n.git.repo) : undefined;
    if (!main || main === n) continue;
    if (i.doc.hidden.includes(n.root.id)) { main.hiddenWorktrees.push(n.root.id); main.hiddenNodes.push(n); } else main.worktrees.push(n);
    nodes.delete(n.root.id);
  }
  // A worktree whose main repo is not listed gets a parent made from the repo path, never a top-level row of its own.
  for (const w of [...nodes.values()]) {
    const repo = w.git && !w.git.main ? w.git.repo : null;
    if (!repo || nodes.has(repo) || w.root.kind === "temp" || w.root.kind === "missing") continue;
    const at = nodes.get(`~synthetic:${repo}`);
    if (at) { at.worktrees.push(w); at.at = latest(at.at, w.at); nodes.delete(w.root.id); continue; }
    const parent: ProjectNode = { ...w, root: { id: repo, name: repo.slice(repo.lastIndexOf("/") + 1) || repo, path_display: repo, kind: "repo" }, group: null, pinned: false, markers: markersOf([]),
      chats: [], git: null, costToday: 0, live: false, worktrees: [w], hiddenWorktrees: [], hiddenNodes: [], synthetic: true };
    nodes.delete(w.root.id);
    nodes.set(`~synthetic:${repo}`, parent);
  }
  // Temp and missing folders leave the tree for their own group; those idle past TEMP_IDLE_DAYS (and not live or pinned) drop out.
  const aside = [...nodes.values()].filter((n) => n.root.kind === "temp" || n.root.kind === "missing");
  for (const n of aside) nodes.delete(n.root.id);
  const stale = (n: ProjectNode) => !n.live && !n.pinned && !familyOf(n).some((x) => x.markers.working || x.markers.needs || x.markers.failed) && (n.at ? i.now - Date.parse(n.at) > TEMP_IDLE_DAYS * DAY_MS : n.root.kind === "missing");
  const temp = aside.filter((n) => !stale(n)).sort(byName);
  const sort = sorter(i);
  for (const n of nodes.values()) n.worktrees.sort(byName);
  for (const n of nodes.values()) if (isQuiet(n, i)) n.quiet = true;
  const shown = [...nodes.values()].filter((n) => keep(n, i));
  const known = new Set(i.doc.groups.map((g) => g.id));
  const lists: (SidebarGroup | null)[] = [...i.doc.groups, null];
  const groups = lists
    .filter((g) => i.filters.group === null || (g?.id ?? "") === i.filters.group)
    .map((g): GroupNode => {
      const projects = shown.filter((n) => (n.group && known.has(n.group) ? n.group : null) === (g?.id ?? null)).sort(sort);
      return { group: g, projects, count: projects.length, markers: anyOf(projects.flatMap((p) => familyOf(p).map((x) => x.markers))) };
    })
    // While searching or filtering, empty groups step aside; otherwise an empty group still shows (a drop target).
    .filter((g) => g.count > 0 || (g.group !== null && !i.query && !i.filters.status.length));
  const flat = groups.flatMap((g) => g.projects);
  return { groups, flat, all, attention: attentionOf([...nodes.values(), ...temp]), total: listed.length, temp: i.query ? [] : temp };
}

/** The bell: chats waiting for the owner, then chats that finished while away, newest first. Derived, so an item leaves when its state resolves. */
function attentionOf(nodes: readonly ProjectNode[]): AttentionItem[] {
  const all = nodes.flatMap(familyOf);
  const items = all.flatMap((n) => n.chats.filter((c) => c.state.state === "waiting" || c.unread).map((c): AttentionItem => ({
    chat: c.id, root: n.root.id, project: n.root.name, title: c.title, kind: c.state.state === "waiting" ? "needs" : "done", at: c.at,
  })));
  return items.sort((a, b) => Number(a.kind === "done") - Number(b.kind === "done") || (b.at ?? "").localeCompare(a.at ?? ""));
}

/** Short relative time for the cards of the Workspace board: "now", "5m", "4h", "2d", "3w". */
export function shortAgo(at: string | null, now: number): string {
  if (!at) return "";
  const s = Math.max(0, (now - Date.parse(at)) / 1000);
  if (s < 60) return SAY().now;
  if (s < 604_800) return fmtDuration(s * 1000);
  return SAY().weeks(Math.floor(s / 604_800));
}

/** Initials for the collapsed strip: "claude-smart-model" → "CS", "acme" → "AC". */
export function initials(name: string): string {
  const parts = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return (parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : (parts[0] ?? name).slice(0, 2)).toUpperCase();
}

/** The next chat waiting for the owner after `current` (wraps), for the "next needs-you" shortcut. */
export function nextNeedsYou(items: readonly AttentionItem[], current: string | undefined): AttentionItem | undefined {
  const needs = items.filter((a) => a.kind === "needs");
  const at = needs.findIndex((a) => a.chat === current);
  return needs[(at + 1) % Math.max(1, needs.length)];
}

/** How many filters are on, for the badge on the filter button. */
export const filterCount = (f: Filters): number => f.status.length + Number(f.group !== null) + Number(f.idleDays !== null);

/** Days an agent worktree may sit idle before it folds into "+N old worktrees". */
export const OLD_WORKTREE_DAYS = 7;
/** Branch of the worktrees agents create (`central/ag-<hash>`), or a folder under `.claude/worktrees/` (the app's own agent worktrees). */
const AGENT_BRANCH = /^central\/ag-/;
const AGENT_DIR = /[\\/]\.claude[\\/]worktrees[\\/]/;
export const isAgentWorktree = (n: ProjectNode): boolean => AGENT_BRANCH.test(n.git?.branch ?? "") || AGENT_DIR.test(n.root.path_display);

/** Worktrees split for display: the old ones are agent worktrees with nothing running or waiting and no activity for OLD_WORKTREE_DAYS. */
export function splitWorktrees(list: readonly ProjectNode[], now: number): { fresh: ProjectNode[]; old: ProjectNode[] } {
  const isOld = (w: ProjectNode) => isAgentWorktree(w) && !w.markers.working && !w.markers.needs && !w.markers.failed && (!w.at || now - Date.parse(w.at) > OLD_WORKTREE_DAYS * DAY_MS);
  return { fresh: list.filter((w) => !isOld(w)), old: list.filter(isOld) };
}
