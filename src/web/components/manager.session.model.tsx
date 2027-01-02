import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { applyEvent, emptyChat, endTurn, type ChatState, type WireEvent } from "@/lib/managers.model.ts";
import { isSyntheticTurnEnd } from "@/lib/managers.turn.ts";
import { reduceShells, type ShellRun } from "@/lib/workspace.background.ts";

// Session-view state on top of the shared chat reducer: turn footers and worker groups, which `ChatState` does not keep.

/** `by` of a card that left the host's open list while this page was not listening: how it was answered is not known here. */
export const GONE_BY = "elsewhere";

/** "$0.08 · 41 s" under the last message of a turn. */
export interface Footer {
  afterId: string | null;
  costUsd: number;
  durationMs: number;
  isError: boolean;
  /** Who interrupted the turn ("owner", "budget"…), as the host recorded it; absent when nobody did. */
  cutBy?: string;
}

/** Worker (sub-agent) events under one Agent/Task call. */
export interface WorkerGroup {
  parentToolUseId: string;
  count: number;
  kinds: Record<string, number>;
  /** The tool the worker called last, live from its events (the host's list only refreshes on start and end). */
  lastTool?: string;
}

export interface ChatView {
  chat: ChatState;
  footers: Footer[];
  workers: WorkerGroup[];
  /** Real worker state from the host status view; null from an older host, which leaves the Agent-call derivation as the fallback. */
  workerViews: WorkerView[] | null;
  /** Background commands running now (from the `task` events), so the chat can say what keeps it busy. */
  shells: readonly ShellRun[];
  /** A snapshot shared no message with what was held: turns are missing between them until the transcript is read. */
  gap?: Gap;
  /** The rows are the ones held from before (manager.session.held.ts); the first snapshot takes them over. */
  kept?: true;
}

/** `stale`: the ids held before that snapshot, to drop once read again; `anchor`: the oldest of them the transcript can name. */
export interface Gap {
  stale: readonly string[];
  anchor?: string;
}

export const emptyView = (): ChatView => ({ chat: emptyChat(), footers: [], workers: [], workerViews: null, shells: [] });

/** Takes `workers` from a status view or frame when it carries them (an array), else keeps what the view had. */
export const withWorkerViews = (v: ChatView, src: object): ChatView => {
  const w = (src as { workers?: unknown }).workers;
  return Array.isArray(w) ? { ...v, workerViews: w as WorkerView[] } : v;
};

/** Replaces the worker list (an action result or a live refetch). */
export const setWorkerViews = (v: ChatView, list: WorkerView[]): ChatView => ({ ...v, workerViews: list });

/** A status frame says who works now: without a child nothing does, so a turn that was open is over (a host restart, a crash, a stop). */
export function withStatus(v: ChatView, m: Pick<ManagerRecord, "pid">): ChatView {
  const chat = m.pid === null ? endTurn(v.chat) : v.chat;
  return chat === v.chat ? v : { ...v, chat };
}

const AGENT_TOOLS =["Agent", "Task"];
/**
 * True for an event after which the host's worker list may have changed: a task event (a terminal chat's ledger sends one per
 * worker start and stop), a turn end, an Agent/Task call starting (a foreground worker has no task event) or returning.
 */
export const touchesWorkers = (ev: WireEvent, tools: Record<string, { name: string }>): boolean =>
  ev.type === "task" || ev.type === "turn_end" || (ev.type === "message" && ev.toolUses.some((t) => AGENT_TOOLS.includes(t.name)))
  || (ev.type === "tool_result" && AGENT_TOOLS.includes(tools[ev.toolUseId]?.name ?? ""));

export const isWire = (v: unknown): v is WireEvent => typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string";

function addWorker(groups: WorkerGroup[], ev: Extract<WireEvent, { type: "worker" }>): WorkerGroup[] {
  const cur = groups.find((g) => g.parentToolUseId === ev.parentToolUseId) ?? { parentToolUseId: ev.parentToolUseId, count: 0, kinds: {} };
  const lastTool = ev.toolUses?.at(-1)?.name ?? cur.lastTool;
  const next = { ...cur, count: cur.count + 1, kinds: { ...cur.kinds, [ev.kind]: (cur.kinds[ev.kind] ?? 0) + 1 }, ...(lastTool ? { lastTool } : {}) };
  return [...groups.filter((g) => g !== cur), next];
}

/** Applies one live event; returns the same object when the chat reducer dropped it (a duplicate), so no footer is added twice. */
export function reduceView(v: ChatView, ev: WireEvent): ChatView {
  const next = reduceChat(v, ev);
  const shells = reduceShells(next.shells, ev);
  return shells === next.shells ? next : { ...next, shells };
}

function reduceChat(v: ChatView, ev: WireEvent): ChatView {
  if (ev.type === "worker") return { ...v, workers: addWorker(v.workers, ev) };
  const chat = applyEvent(v.chat, ev);
  if (chat === v.chat) return v;
  if (ev.type !== "turn_end") return { ...v, chat };
  // A terminal manager's synthetic turn end has no cost or duration: no footer, and the running total stays (applyTurnEnd).
  if (isSyntheticTurnEnd(ev)) return { ...v, chat };
  // A turn's own cost is its per-model split (`model_usage_since_last_result`). `total_cost_usd` is the process's running
  // total, so without the split a turn costs the difference; a view opened mid-chat has no earlier total and would
  // otherwise show the whole chat's cost as this turn's.
  // ponytail: after a respawn the total restarts at 0 and the first turn shows its own total, which is right.
  const prev = v.chat.costUsd;
  const costUsd = ev.models ? ev.models.reduce((n, m) => n + m.costUsd, 0) : ev.costUsd >= prev ? ev.costUsd - prev : ev.costUsd;
  return { ...v, chat, footers: [...v.footers, { afterId: v.chat.messages.at(-1)?.id ?? null, costUsd, durationMs: ev.durationMs, isError: ev.isError, ...(ev.cut ? { cutBy: ev.cut.by } : {}) }] };
}

type Note = WireEvent & { kind: string; text: string };
const RESTART_KINDS = ["restored", "restarted", "host-restart"];
const isRestartNote = (e: WireEvent): e is Note => (e.type as string) === "system" && RESTART_KINDS.includes((e as Note).kind);

/**
 * A restart note from a snapshot. The host sends it with no id and no time, so what follows it in the snapshot says where it stands:
 * in front of the first of those the view already holds, where it ends nothing. One that is there already was read before.
 */
function mergeNote(v: ChatView, note: Note, after: readonly WireEvent[]): ChatView {
  const { messages } = v.chat;
  const later = new Set(after.map((e) => (e.type === "user" ? e.uuid : e.type === "message" ? e.msgId : undefined)));
  const found = messages.findIndex((m) => later.has(m.id));
  const at = found < 0 ? messages.length : found;
  for (let i = at - 1; i >= 0 && messages[i]!.system; i--) if (messages[i]!.system === note.kind && messages[i]!.text === note.text) return v;
  if (found < 0) return reduceView(v, note);
  const row = { ...applyEvent(emptyChat(), note).messages[0]!, id: `system:${messages.length}` };
  return { ...v, chat: { ...v.chat, messages: messages.toSpliced(at, 0, row) } };
}

/**
 * Applies a host ring snapshot on top of what the view has: repeats are dropped by the chat reducer, so a reconnect keeps earlier
 * turns. Worker counts can't be deduped, so groups in the snapshot replace the ones held.
 */
export function mergeSnapshot(v: ChatView, events: readonly unknown[]): ChatView {
  if (v.kept) return joinKept(v, events);
  const evs = events.filter(isWire);
  const next = evs.reduce((s, e, i) => (e.type === "worker" ? s : isRestartNote(e) ? mergeNote(s, e, evs.slice(i + 1)) : reduceView(s, e)), v);
  const snap = evs.reduce<WorkerGroup[]>((g, e) => (e.type === "worker" ? addWorker(g, e) : g), []);
  if (snap.length === 0) return next;
  return { ...next, workers: [...v.workers.filter((w) => !snap.some((s) => s.parentToolUseId === w.parentToolUseId)), ...snap] };
}

const messageIds = (events: readonly unknown[]): string[] =>
  events.filter(isWire).flatMap((e) => (e.type === "user" ? [e.uuid, ...(e.again ?? [])] : e.type === "message" || e.type === "delta" ? [e.msgId] : []));

/** True when the snapshot (the host's current turn only) names none of the messages held, so turns between them may be missing. */
export function hasGap(v: ChatView, events: readonly unknown[]): boolean {
  const ids = new Set(messageIds(events));
  return !v.chat.messages.some((m) => ids.has(m.id)) && !Object.keys(v.chat.streaming).some((id) => ids.has(id));
}

/**
 * The first snapshot over rows held from before: from the first one it names on, the host's own take their place (held rows know no
 * tools); the ones before it stay until the transcript was read.
 */
function joinKept({ kept: _, ...v }: ChatView, events: readonly unknown[]): ChatView {
  const live = new Set(messageIds(events));
  const cut = v.chat.messages.findIndex((m) => live.has(m.id));
  const before = cut < 0 ? v.chat.messages : v.chat.messages.slice(0, cut);
  const next = mergeSnapshot({ ...v, chat: { ...v.chat, messages: before } }, events);
  if (!before.length) return next;
  // His own rows have the same id in the transcript, an answer may not.
  const anchor = (before.find((m) => m.role === "user") ?? before.find((m) => m.role !== "notice"))?.id;
  return { ...next, gap: { stale: before.map((m) => m.id), anchor } };
}

/** `mergeSnapshot` for a chat that was away: the rows held stay, and `gap` notes which of them to read again. */
export function takeSnapshot(v: ChatView, events: readonly unknown[]): ChatView {
  if (v.kept || !hasGap(v, events)) return mergeSnapshot(v, events);
  // After a gap, a turn still open or an answer still streaming that the snapshot does not name is over: its end was never heard.
  // A message of the owner still queued on the host stays in view: it is listed from the chat's record, not from here.
  const open = new Set(events.filter(isWire).flatMap((e) => (e.type === "lifecycle" ? [e.commandUuid] : messageIds([e]))));
  const next = mergeSnapshot({ ...v, chat: { ...v.chat, streaming: {}, pending: v.chat.pending.filter((u) => open.has(u)) } }, events);
  const anchor = v.gap?.anchor ?? v.chat.messages.find((m) => m.role !== "notice")?.id;
  return { ...next, gap: { stale: [...new Set([...(v.gap?.stale ?? []), ...v.chat.messages.map((m) => m.id)])], anchor } };
}

/** Drops the rows of `done`, now that the transcript read covers them. A gap found since then stays, without those. */
export function rebase(v: ChatView, done: Gap): ChatView {
  const drop = new Set(done.stale);
  const rest = v.gap && v.gap !== done ? v.gap.stale.filter((id) => !drop.has(id)) : [];
  const gap = v.gap && v.gap !== done ? { stale: rest, anchor: rest.includes(v.gap.anchor ?? "") ? v.gap.anchor : undefined } : undefined;
  return { ...v, chat: { ...v.chat, messages: v.chat.messages.filter((m) => !drop.has(m.id)) }, gap };
}

/** Transcript items older than the live chat: everything before the first live message the transcript also has, less the compactions the live chat already shows. */
export function olderThanLive(items: readonly UiMessage[], chat: ChatState): UiMessage[] {
  const live = new Set(chat.messages.map((m) => m.id));
  const tidied = new Set(chat.messages.flatMap((m) => m.tidy ?? []));
  const cut = items.findIndex((m) => live.has(m.id));
  return (cut < 0 ? items : items.slice(0, cut)).filter((m) => !m.tidy || !tidied.has(m.tidy));
}

/** Inserts or replaces an approval by id. */
export const upsertApproval = (list: readonly Approval[], a: Approval): Approval[] => [...list.filter((x) => x.id !== a.id), a];

/** Marks an approval answered from a `resolved` frame. */
export const resolveApproval = (list: readonly Approval[], r: { approvalId: string; decision: string; by: string }, at: string): Approval[] =>
  list.map((a) => (a.id === r.approvalId ? { ...a, status: r.decision === "allow" ? "allowed" : "denied", by: r.by, answeredAt: at } : a));

/** The crash cap (`crashMax`) the status view carries; undefined from an older host. */
export const crashMaxOf = (m: object): number | undefined => {
  const v = (m as { crashMax?: unknown }).crashMax;
  return typeof v === "number" ? v : undefined;
};

const SAY = words(
  {
    crash: (n: number, max: number | undefined) => `Restarted after crash · ${n}${max ? `/${max}` : ""}`,
    host: (n: number) => `Restarted with the host${n > 1 ? ` · ${n}×` : ""}`,
    mixed: (n: number) => `Restarted ${n}×`,
    cut: "Host restarted while this manager was working",
  },
  {
    crash: (n, max) => `Dimulai ulang setelah crash · ${n}${max ? `/${max}` : ""}`,
    host: (n) => `Dimulai ulang bersama host${n > 1 ? ` · ${fmtInt(n)}×` : ""}`,
    mixed: (n) => `Dimulai ulang ${fmtInt(n)}×`,
    cut: "Host dimulai ulang saat manager ini sedang bekerja",
  },
);

/** How long a restart stays in the chat: after this it is history, not news, and the line goes. */
export const RESTART_SHOWN_MS = 6 * 60 * 60 * 1000;

/**
 * The one line the record adds for recent automatic restarts, merged (never one row per restart):
 * crashes read "Restarted after crash · 2/3" (the cap when `crashMax` is known), a resume after a host restart
 * "Restarted with the host", and a mix "Restarted 3×". Restarts older than `RESTART_SHOWN_MS` are left out.
 * A kind the chat already holds as a `system` event (`seen`) is skipped, so the record is only the source when the events aren't.
 */
export function systemRows(m: Pick<ManagerRecord, "restarts" | "exit"> & { hostResumes?: string[] }, crashMax?: number, seen: readonly string[] = [], now = Date.now()): { key: string; text: string; at: string }[] {
  const recent = (at: string) => Date.parse(at) > now - RESTART_SHOWN_MS;
  const planned = new Set(m.hostResumes ?? []);
  const crashes = seen.includes("restarted") ? [] : m.restarts.filter((at) => recent(at) && !planned.has(at));
  const hosts = seen.includes("host-restart") ? [] : m.restarts.filter((at) => recent(at) && planned.has(at));
  const all = [...crashes, ...hosts].sort();
  if (all.length) {
    const text = hosts.length === 0 ? SAY().crash(crashes.length, crashMax)
      : crashes.length === 0 ? SAY().host(hosts.length)
      : SAY().mixed(all.length);
    return [{ key: `restart:${all.at(-1)}`, text, at: all.at(-1)! }];
  }
  const cut = m.exit?.reason === "host-restart" && !seen.includes("host-restart") && recent(m.exit.at);
  return cut ? [{ key: "host-restart", text: SAY().cut, at: m.exit!.at }] : [];
}

/** Where each of those rows stands: in front of the first shown message newer than it; under `null`, after them all.
 *  A row with `after` stands right behind that message instead, whatever its time, and is left out while it is not shown. */
export const placeRows = <R extends { at: string; after?: string }>(rows: readonly R[], shown: readonly { id: string; at?: number; ts?: string | null }[]): Map<string | null, R[]> =>
  Map.groupBy(
    rows.filter((r) => r.after === undefined || shown.some((m) => m.id === r.after)),
    (r) => shown.find((m, i) => (r.after === undefined ? (m.at ?? Date.parse(m.ts ?? "")) > Date.parse(r.at) : shown[i - 1]?.id === r.after))?.id ?? null,
  );

/** The crash note the host sends as a user turn reads as a system row, not as the owner's words; his own words never do, whatever they look like. */
export const isHostNote = (m: { text: string; own?: true }): boolean => !m.own && m.text.startsWith("[claude-manager]");
