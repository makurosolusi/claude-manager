// What the copy of this tab (view.tab.ts) may hold over a reload (docs/plans/chat-keeps.md, 2A). An allow-list: a path that is not
// here is not kept. Unlike view.allow.ts text is allowed, but never a state that could read as running now.
import { SESSION_STATUS_MIN } from "../../server/dashboard.types.ts";
import type { ManagerRow, ManagersList } from "../../server/managers.types.ts";
import { neverOld } from "./api.store.ts";
import type { ChatMessage } from "./managers.model.ts";
import { keptData } from "./view.allow.ts";

/** `never`, `keep` as it is, or what may be kept of an answer (undefined: nothing, its shape is unknown). */
export type TabRule = "never" | "keep" | ((data: unknown) => unknown);

type Fields = Record<string, unknown>;

/** `value` with every record in it passed through `fix`; one for which it gives undefined is left out. */
function each(value: unknown, fix: (record: Fields) => Fields | undefined): unknown {
  if (Array.isArray(value)) return value.map((v) => each(v, fix)).filter((v) => v !== undefined);
  if (value === null || typeof value !== "object") return value;
  const fixed = fix(value as Fields);
  return fixed && Object.fromEntries(Object.entries(fixed).map(([k, v]) => [k, each(v, fix)]).filter(([, v]) => v !== undefined));
}
const still = (fix: (record: Fields) => Fields | undefined) => (data: unknown): unknown => each(data, fix);

const NOT_LIVE_MS = (SESSION_STATUS_MIN.live + 1) * 60_000;

/** A session counts as live by its last activity, and a total by its `live`: neither may say so from memory. */
const noLive = still((r) => {
  const next = { ...r };
  if (typeof r.last_ts === "string") {
    const idle = Date.now() - NOT_LIVE_MS;
    if (Date.parse(r.last_ts) > idle) next.last_ts = new Date(idle).toISOString();
  }
  if (typeof r.live === "number") next.live = 0;
  return next;
});
const noRunningJob = still((r) => (r.status === "running" && "jobId" in r ? undefined : r));
/** "In progress" is where a task stands; that a helper works on it now is the open run. */
const noOpenRun = still((r) => ("wstatus" in r && !r.endedAt ? undefined : r));
const noWorkingRequest = still((r) => (r.state === "working" ? { ...r, state: "next" } : r));

/** A request's card held over a reload names no run, and no request as working. */
const stillCard = still((r) => ("runs" in r ? { ...r, runs: [], running: 0 } : r.state === "working" ? { ...r, state: "next" } : r));

const ENDED: readonly string[] = ["suspended", "exited"];

/** A chat row that claims nothing about now; a message of his that still waits comes back with the read. */
export function stillRow({ workers: _w, stalledWorkers: _s, outside: _o, closing: _c, board: _b, line: _l, waitsBefore: _a, waiting: _q, unread: _u, ...row }: ManagerRow): ManagerRow {
  return { ...row, status: ENDED.includes(row.status) ? row.status : "waiting", pid: null, transcriptPath: null, restarts: [] };
}

/** A row whose host does not answer: it stays, but does not say that it works, needs him, or has helpers at work. */
export function calmRow(row: ManagerRow): ManagerRow {
  if (ENDED.includes(row.status)) return row;
  const { stalledWorkers: _s, outside: _o, ...rest } = row;
  return { ...rest, status: "waiting", workers: 0 };
}

/** Kept as it is, but only in the shape view.allow.ts knows for the path. */
const shaped = (path: string, to: (data: unknown) => unknown = (data) => data) => (data: unknown): unknown => (keptData(path, data) === undefined ? undefined : to(data));

export const CHAT_ROWS = 40;
export const CHAT_BYTES = 300 * 1024;
/** Of a chat row: no tool call, image, summary, or anything not named here. */
const CHAT_FIELDS = ["id", "role", "text", "error", "system", "at", "tidy", "model", "own", "marks", "link", "answers"] as const satisfies readonly (keyof ChatMessage)[];

/** What to hold as `chat:<id>`: finished rows only, oldest first. A row still being written must not be in it. */
export interface HeldChat { rows: ChatMessage[] }

/** The newest rows that fit, as they may outlive a reload. */
export function keptChat(data: unknown): HeldChat | undefined {
  const rows = (data as Partial<HeldChat> | null)?.rows;
  if (!Array.isArray(rows) || !rows.every((r) => typeof r?.id === "string" && typeof r.role === "string" && typeof r.text === "string")) return undefined;
  const kept: ChatMessage[] = [];
  let size = 0;
  for (const row of rows.slice(-CHAT_ROWS).reverse()) {
    const slim = { ...Object.fromEntries(CHAT_FIELDS.flatMap((f) => (row[f] === undefined ? [] : [[f, row[f]]]))), toolIds: [] } as unknown as ChatMessage;
    size += JSON.stringify(slim).length + 1;
    if (size > CHAT_BYTES - 100) break; // the rest is the name and time around the rows
    kept.unshift(slim);
  }
  return { rows: kept };
}

/** Scheme, host and port of a web address; "" for any other. */
function siteOf(url: unknown): string {
  try {
    const { protocol, host } = new URL(String(url));
    return /^https?:$/.test(protocol) ? `${protocol}//${host}` : "";
  } catch {
    return ""; // not an address: nothing to keep
  }
}

/** The open browsers by site, title and whose they are: no path, query, task, step or picture, and nobody waits for him. */
function keptBrowsers(data: unknown): unknown {
  const { sessions, seen } = (data ?? {}) as { sessions?: Fields[]; seen?: Fields[] };
  if (!Array.isArray(sessions) || !Array.isArray(seen)) return undefined;
  const by = (who: unknown) => { const { callerId = null, agent = "" } = (who ?? {}) as Fields; return { callerId, agent }; };
  return {
    sessions: sessions.map((s) => ({
      id: s.id, title: s.title, url: siteOf(s.url), startedBy: s.startedBy, owner: by(s.owner), attached: s.attached ? by(s.attached) : null, chat: s.chat,
      control: s.control, headed: s.headed, createdAt: s.createdAt, attention: null, lastAction: s.lastAction ? "-" : "", // only that there was one: its line stays as tall
    })),
    seen: seen.map((b) => {
      const { agentType = null, cwd } = (b.starter ?? {}) as Fields;
      return { id: b.id, kind: b.kind, firstSeen: b.firstSeen, program: b.program, copy: b.copy, canStop: b.canStop, starter: b.starter ? { agentType, cwd: typeof cwd === "string" ? cwd.split("/").filter(Boolean).pop() ?? null : null } : null };
    }),
  };
}

/** A chat's newest pictures by name, size and where they stand in it; of who sent one only whether it was he here, or another device of his. */
function keptPictures(data: unknown): unknown {
  const { items, next = null } = (data ?? {}) as { items?: Fields[]; next?: unknown };
  if (!Array.isArray(items) || !items.every((it) => typeof it?.key === "string" && typeof it.uuid === "string")) return undefined;
  return {
    items: items.map(({ key, mime, name, size, missing, uuid, idx, kind, by, at }) => ({ key, mime, name, size, missing, uuid, idx, kind, by: by === "loopback" || by === "owner" || by === "tool" ? by : "device", at })),
    next,
  };
}

/** Not kept, with all below them; `NEVER_OLD` (api.store.ts) is added to these. */
export const NEVER: readonly string[] = [
  "/api/config", "/api/people-chat", "/api/peers", "/api/telegram", "/api/messages", "/api/workspace/files", "/api/workspace/changes/diff",
  "/api/whatsnew", "/api/update", "/api/autopilot", "/api/decisions", "/api/budget", "/api/claude/mcp", "/api/claude/binary",
  // About this very moment, or what a tool said.
  "/api/since/now", "/api/managers/outside", "/api/machine/processes", "/api/machine/now", "/api/nodes", "/api/remotes", "/api/windows", "/api/tools/recent",
  // What pages hold by their own name; `page:inbox` also covers `page:inbox.<part>`.
  "page:inbox", "page:telegram.history", "page:central.overview", "page:home.workers", "page:budget", "page:remotes",
];

/** `*` stands for one part of the path. */
const RULES: Readonly<Record<string, TabRule>> = {
  "/api/managers": shaped("/api/managers", (data) => {
    const { managers, max } = data as ManagersList;
    return { managers: managers.map(stillRow), others: [], max } satisfies ManagersList;
  }),
  "/api/workspace/roots": shaped("/api/workspace/roots"),
  // Without its etag: nothing is written against a document from memory.
  "/api/workspace/sidebar": (data) => keptData("/api/workspace/sidebar", data),
  "/api/live": noLive, "/api/overview": noLive, "/api/projects": noLive, "/api/projects/insights": noLive,
  "/api/sessions": noLive, "/api/sessions/summary": noLive, "/api/sessions/groups": noLive, "/api/sessions/*": noLive, "/api/sessions/*/requests": noLive,
  "/api/sessions/*/timeline": "never", "/api/managers/*/board": "never",
  "/api/jobs": noRunningJob, "/api/jobs/*": noRunningJob, "/api/jobs/*/runs": noRunningJob,
  "/api/tasks": noOpenRun, "/api/tasks/requests": noWorkingRequest, "/api/tasks/inbox": "keep", "/api/tasks/analytics": "keep",
  "/api/projects/hidden": "keep", "/api/agents": "keep", "/api/agents/*": "keep", "/api/agent-use": "keep", "/api/tiers": "keep", "/api/roles": "keep",
  "/api/divisions": "keep", "/api/managers/divisions": "keep", "/api/usage/teams": "keep", "/api/usage/speech": "keep",
  "/api/reminders": "keep", "/api/reminders/history": "keep", "/api/notes": "keep", "/api/learning": "keep", "/api/since": "keep",
  "/api/habits": "keep", "/api/habits/rules": "keep", "/api/habits/saver": "keep",
  "/api/brain": "keep", "/api/brain/*": "keep", "/api/brain/*/history": "keep",
  "/api/workspace/history": "keep", "/api/workspace/git": "keep", "/api/workspace/changes": "keep",
  "/api/market/installed": "keep", "/api/market/markets": "keep", "/api/market/agents": "keep", "/api/market/packs": "keep", "/api/market/packs/*": "keep",
  "/api/tools": "keep", "/api/tools/use": "keep", "/api/tools/toolbox": "keep",
  "/api/machine/system": "keep", "/api/machine/usage": "keep", "/api/machine/trash": "keep", "/api/machine/history": "keep", "/api/storage": "keep",
  "/api/claude/projects": "keep", "/api/claude/version": "keep",
  // This machine's rows of the Work overview; whether one is stalled is a claim about now. Other machines' are not kept.
  "page:work.overview": still((r) => ("stalled" in r ? { ...r, stalled: false } : r)),
  "page:work.remotes": "never",
  "page:notes": "keep", "page:notes.roots": "keep", "page:notes.open": "keep", "page:brain.global": "keep",
  // The cards beside the chat, by the name they give useDockRead and useHeld.
  "card:since": "keep", "card:notes": "keep", "card:saver": "keep", "card:suggestion": "keep", "card:rules": "keep", "card:images": "keep",
  "card:checked": "keep", "card:changes": "keep", "card:archived": "keep", "card:timeline.projects": "keep",
  "card:requests": noWorkingRequest, "card:timeline": noWorkingRequest, "card:browsers": keptBrowsers, "card:request.cards": stillCard, "card:pictures": keptPictures,
  // Held between pages only: private, running now, or his messages with a helper's steps.
  "card:connection": "never", "card:machine": "never", "card:machine.history": "never", "card:people": "never", "card:telegram": "never", "card:messages": "never", "card:managers": "never", "card:now.hints": "never",
  "card:request.detail": "never", "card:task.messages": "never",
};

const PATTERNS = Object.keys(RULES).filter((p) => p.includes("*")).map((p) => [new RegExp(`^${p.replaceAll("*", "[^/]+")}$`), RULES[p]!] as const);

/** The rule for a path or a held name; undefined when nobody decided yet, which counts as `never`. */
export function ruleOf(path: string): TabRule | undefined {
  if (path.startsWith("chat:")) return keptChat;
  if (path.startsWith("ui:")) return "keep";
  // A path's parts are split by "/", a page name's by ".".
  if (neverOld(path) || NEVER.some((p) => path === p || path.startsWith(p.startsWith("page:") ? `${p}.` : `${p}/`))) return "never";
  return (Object.hasOwn(RULES, path) ? RULES[path] : undefined) ?? PATTERNS.find(([re]) => re.test(path))?.[1];
}

/** What of `data` may outlive a reload; undefined = nothing. */
export function tabData(path: string, data: unknown): unknown {
  const rule = ruleOf(path);
  if (rule === undefined || rule === "never") return undefined;
  if (rule === "keep") return data;
  try {
    return rule(data);
  } catch (err) {
    console.warn(`tab copy: an answer of ${path} has an unknown shape: ${String(err)}`);
    return undefined;
  }
}
