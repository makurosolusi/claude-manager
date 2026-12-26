import type { WorkerView } from "../../host/workers.types.ts";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { isCentralRow } from "./central.ts";
import { matchesBoard } from "./workspace.board.ts";
import { familyOf, type ChatLine, type ProjectNode } from "./workspace.sidebar.model.ts";

// The Status view of the Workspace board, pure: which column a project is in, what its card says and which one to open first.
// It reads only what the pane already holds (the managers list, the running helpers, the "Needs you" list). No copy here.

export type BoardStatus = "needs" | "working" | "ready" | "quiet";
export const BOARD_STATUSES: readonly BoardStatus[] = ["needs", "working", "ready", "quiet"];
/** `fresh`: the list was read since this page loaded; until then nothing is called working. */
export interface BoardFeed { live: readonly ManagerRow[]; workers: Readonly<Record<string, readonly WorkerView[]>>; fresh: boolean }
export interface BoardAct { kind: "answer" | "allow" | "check" | "open"; chat: string; need?: NeedItem }
export interface CardFacts {
  node: ProjectNode; status: BoardStatus; failed: boolean;
  /** The chat the card speaks about. */ lead: ChatLine | null;
  /** What it does now; null when the host names no step and no helper. */ now: string | null;
  /** Since when it waits, or since when its oldest running helper works. */ since: number | null;
  helpers: number; open: number; ready: number; act: BoardAct | null;
  /** The last activity in the project or its worktrees. */ at: string | null;
  /** A quiet project with a chat held by a limit, the connection or a restart still to come; `until` = that restart, when named. */ paused: { until: number | null } | null;
}

const TASK_ID = /^T-\d+\s*/;
const running = (w: WorkerView) => w.status === "running" || w.status === "stopping";
const least = (times: readonly number[]): number | null => (times.length ? Math.min(...times) : null);
/** Pauses that end by themselves or with his help; a stopped or sleeping chat is no news. */
const HELD: ReadonlySet<string> = new Set(["budget", "connection", "resuming"]);
const askKind =(need: NeedItem): BoardAct["kind"] => (need.kind === "approval" || need.kind === "browser" ? "allow" : need.kind === "question" ? "answer" : "open");

/** `answered`: chat → when he answered its approval here; a wait that began before that is over, though the list still says it. */
export function cardFacts(node: ProjectNode, feed: BoardFeed, needs: readonly NeedItem[], answered: ReadonlyMap<string, number> = new Map()): CardFacts {
  const goesOn = (c: ChatLine): ChatLine => {
    const at = answered.get(c.id);
    return at !== undefined && c.state.state === "waiting" && (c.state.since ?? 0) <= at ? { ...c, state: { ...c.state, state: "working" } } : c;
  };
  const chats = familyOf(node).flatMap((n) => n.chats).filter((c) => !isCentralRow({ agent: c.agent })).map(goesOn);
  const byId = new Map(chats.map((c) => [c.id, c]));
  const mine = needs.filter((n) => n.managerId !== null && byId.has(n.managerId));
  const asks = mine.filter((n) => n.kind !== "finished").sort((a, b) => a.at - b.at);
  const finished = mine.filter((n) => n.kind === "finished");
  const stuck = chats.filter((c) => c.state.state === "waiting" || c.state.state === "failed");
  const working = feed.fresh ? chats.filter((c) => c.state.state === "working") : [];
  const ready = [...new Set([...finished.map((n) => n.managerId!), ...chats.filter((c) => c.unread && c.state.state !== "working").map((c) => c.id)])];
  const status: BoardStatus = asks.length || stuck.length ? "needs" : working.length ? "working" : ready.length ? "ready" : "quiet";

  const held = status === "quiet" ? chats.find((c) => c.state.state === "paused" && HELD.has(c.state.reason)) : undefined;

  const helpersOf =(c: ChatLine) => (feed.workers[c.id] ?? []).filter(running);
  const lead = status === "needs" ? (asks[0] ? byId.get(asks[0].managerId!)! : stuck[0]!)
    : status === "working" ? (working.find((c) => helpersOf(c).length) ?? working[0]!)
    : status === "ready" ? byId.get(ready[0]!)!
    : held ?? [...chats].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0] ?? null;

  const rows = feed.live.filter((m) => byId.has(m.id));
  const helpers = working.flatMap(helpersOf);
  const step = rows.find((m) => m.id === lead?.id)?.board?.step?.replace(TASK_ID, "");
  const since = status === "needs" ? least([...asks.map((n) => n.at), ...stuck.flatMap((c) => c.state.since ?? [])])
    : status === "working" ? least(helpers.map((w) => Date.parse(w.startedAt))) : null;

  let act: BoardAct | null = null;
  if (status === "needs") {
    const need = asks[0];
    // A manager's own question reaches the needs list as an approval; the chat's reason tells the two apart.
    const kind = need ? (need.kind === "approval" && lead!.state.reason === "question" ? "answer" : askKind(need)) : lead!.state.state !== "waiting" ? "open" : lead!.state.reason === "approval" ? "allow" : "answer";
    act = { kind, chat: lead!.id, ...(need && { need }) };
  } else if (status === "ready") {
    const need = finished.find((n) => n.managerId === lead!.id);
    act = { kind: "check", chat: lead!.id, ...(need && { need }) };
  }

  const restart = Date.parse(rows.find((m) => m.id === held?.id)?.resumeAt ?? "");

  return {
    node, status, lead, since, act, ready: ready.length, paused: held ? { until: Number.isFinite(restart) ? restart : null } : null,
    failed: stuck.some((c) => c.state.state === "failed") || asks.some((n) => n.kind === "crash"),
    now: status === "working" ? step || helpers[0]?.description || null : null,
    helpers: feed.fresh ? chats.reduce((sum, c) => sum + c.state.workers, 0) : 0,
    open: rows.reduce((sum, m) => sum + (m.board ? Math.max(0, m.board.total - m.board.done) : 0), 0),
    at: familyOf(node).reduce<string | null>((latest, n) => (n.at && (!latest || n.at > latest) ? n.at : latest), null),
  };
}

const newest = (a: CardFacts, b: CardFacts) => (b.at ?? "").localeCompare(a.at ?? "") || a.node.root.name.localeCompare(b.node.root.name);
const longestWaiting = (a: CardFacts, b: CardFacts) => (a.since ?? Infinity) - (b.since ?? Infinity) || newest(a, b);
const pinnedThenNewest = (a: CardFacts, b: CardFacts) => Number(b.node.pinned) - Number(a.node.pinned) || newest(a, b);

/** The columns in order, the empty ones left out. */
export function statusColumns(cards: readonly CardFacts[], query: string): { id: BoardStatus; cards: CardFacts[] }[] {
  const hits = cards.filter((c) => matchesBoard(c.node, query));
  return BOARD_STATUSES.map((id) => ({ id, cards: hits.filter((c) => c.status === id).sort(id === "needs" ? longestWaiting : pinnedThenNewest) }))
    .filter((column) => column.cards.length > 0);
}

/** The numbers of the sentence on top and the card it offers: what waits, else what is ready or working, else the last used. */
export function boardBrief(cards: readonly CardFacts[]): { working: number; needs: number; ready: number; paused: number; first: CardFacts | null } {
  const columns = statusColumns(cards, "");
  const of = (id: BoardStatus) => columns.find((c) => c.id === id)?.cards ?? [];
  const last = of("quiet").filter((c) => c.at).sort(newest)[0];
  return { working: of("working").length, needs: of("needs").length, ready: of("ready").length, paused: of("quiet").filter((c) => c.paused).length, first: of("needs")[0] ?? of("ready")[0] ?? of("working")[0] ?? last ?? null };
}

/** The card an arrow key moves to from `id`: up and down within a column, left and right to the next one; null at an edge. */
export function nextCard(columns: readonly (readonly string[])[], id: string, key: string): string | null {
  const col = columns.findIndex((c) => c.includes(id));
  if (col < 0) return columns[0]?.[0] ?? null;
  const row = columns[col]!.indexOf(id);
  if (key === "ArrowUp" || key === "ArrowDown") return columns[col]![row + (key === "ArrowDown" ? 1 : -1)] ?? null;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const to = columns[col + (key === "ArrowRight" ? 1 : -1)];
  return to?.[Math.min(row, to.length - 1)] ?? null;
}
