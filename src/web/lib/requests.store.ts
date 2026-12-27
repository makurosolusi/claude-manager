// What "Your requests" has read, one copy per project for the card, the drawer and the expanded view. A refresh reads page one
// only: it never drops older days, drops what he typed or folds anything.
import { useSyncExternalStore } from "react";
import type { RequestDay, RequestDetail, RequestRow, RequestsPage } from "../../tasks/requests.types.ts";
import { matchesSearch, searchWords } from "../../tasks/search.match.ts";
import type { SmartFilter } from "./requests.filter.ts";
// The task reads check the page token: a bare getJson is refused with 403.
import { getJsonWithToken } from "@/lib/workspace.files.ts";

const REQUESTS_PATH = "/api/tasks/requests";
/** The store key for the requests of every project: its own copy, never shared with one project's card. */
export const ALL_PROJECTS = "*";

/** The store key of a search: its own copy, so the project's list is untouched and back at once when the search is cleared. */
export const searchKey = (project: string, q: string): string => (searchWords(q).length ? `${project}\n${q.trim()}` : project);
/** The search of a store key, "" for a plain list. */
export const queryOf = (key: string): string => (key.includes("\n") ? key.slice(key.indexOf("\n") + 1) : "");

async function readPage(key: string, more: { before?: string } = {}): Promise<RequestsPage> {
  const project = key.split("\n", 1)[0]!;
  const q = queryOf(key);
  const page = await getJsonWithToken<RequestsPage>(REQUESTS_PATH, { ...(project === ALL_PROJECTS ? { all: "1" } : { project }), tz: timeZone(), ...more, ...(q ? { q } : {}) });
  return q && page.matched === undefined ? narrowed(page, searchWords(q)) : page;
}

/** An older host ignores `q`: its page is cut down here by what a row says, and its totals are left out. */
function narrowed(page: RequestsPage, find: readonly string[]): RequestsPage {
  const rows = (list: readonly RequestRow[]) => list.filter((r) => matchesSearch(find, r.id, r.title, r.label));
  const { closed: _all, openEarlier, ...rest } = page;
  return {
    ...rest,
    days: page.days.map((d) => ({ ...d, rows: rows(d.rows), talks: d.talks.filter((t) => matchesSearch(find, null, t.text)) })),
    ...(openEarlier ? { openEarlier: rows(openEarlier) } : {}),
  };
}

export const readDetail = (id: number): Promise<RequestDetail> => getJsonWithToken<RequestDetail>(`${REQUESTS_PATH}/${id}`);

export const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** `YYYY-MM-DD` of a moment in the browser's time zone, as the host groups days. */
export const dayOf = (ms: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: timeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

export interface RequestsState {
  days: readonly RequestDay[];
  openEarlier: readonly RequestRow[];
  /** The oldest day of the last page one: rows before it are only fresh in `openEarlier`. */
  firstFrom: string;
  next: string | null;
  /** Older pages are loaded: `next` is theirs. */
  older: boolean;
  /** Which days are open, decided when a day first shows and then only by him. */
  opened: Readonly<Record<string, boolean>>;
  /** What he typed as "not right yet" and has not sent, by row key. */
  drafts: Readonly<Record<string, string>>;
  earlierOpen: boolean;
  /** Rows (by key) with a decision on its way. */
  acting: readonly string[];
  busy: boolean;
  moreFail: boolean;
  /** Page one was read at least once: only then "no requests" is true. */
  loaded: boolean;
  /** The last read of page one failed. */
  failed: boolean;
  /** Which state he filtered on; kept over a page load (requests.filter.ts), except a search's. */
  filter: SmartFilter;
  /** The "Put off" section of the smart order is folded until he opens it. */
  heldOpen: boolean;
  /** All closed requests of the project; absent from an older host. */
  closed?: RequestsPage["closed"];
  /** A search only: how many match, as the host counted them. */
  matched?: number;
  /** Open work that is no request, from page one; absent from an older host. */
  beside?: RequestsPage["beside"];
}

const EMPTY: RequestsState = { days: [], openEarlier: [], firstFrom: "", next: null, older: false, opened: {}, drafts: {}, earlierOpen: false, acting: [], busy: false, moreFail: false, loaded: false, failed: false, filter: "all", heldOpen: false };
/** A search shows every match, so nothing starts folded. */
const FOUND: RequestsState = { ...EMPTY, heldOpen: true, earlierOpen: true };
const states = new Map<string, RequestsState>();
const subs = new Set<() => void>();

export const requestsState = (project: string): RequestsState => states.get(project) ?? (queryOf(project) ? FOUND : EMPTY);
export function patchRequests(project: string, patch: Partial<RequestsState>): void {
  states.set(project, { ...requestsState(project), ...patch });
  subs.forEach((f) => f());
}
/** The older page on its way, per project. */
const loading = new Map<string, Promise<void>>();
export const resetRequests = (): void => { states.clear(); loading.clear(); mode = null; };
const sub = (fn: () => void) => { subs.add(fn); return () => void subs.delete(fn); };

export type RequestsMode = "smart" | "date";
const MODE_KEY = "cm-requests-order";
let mode: RequestsMode | null = null;

/** The order he chose, for every project and every place that shows the list; Smart when unset or storage is blocked. */
export function requestsMode(): RequestsMode {
  if (mode) return mode;
  try {
    mode = localStorage.getItem(MODE_KEY) === "date" ? "date" : "smart";
  } catch {
    mode = "smart";
  }
  return mode;
}

export function setRequestsMode(next: RequestsMode): void {
  mode = next;
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch (e) {
    console.warn(`requests: could not save ${MODE_KEY}: ${e instanceof Error ? e.message : String(e)}`);
  }
  subs.forEach((f) => f());
}
export const useRequestsMode = (): RequestsMode => useSyncExternalStore(sub, requestsMode, requestsMode);

export function useRequestsState(project: string): RequestsState {
  const read = () => requestsState(project);
  return useSyncExternalStore(sub, read, read);
}

const newestFirst = (days: Iterable<RequestDay>): RequestDay[] => [...days].sort((a, b) => b.day.localeCompare(a.day));

/** Today and the newest earlier day open, older ones folded (in a search all open); a day already decided keeps what it has. */
function decide(opened: RequestsState["opened"], days: readonly RequestDay[], today: string, every: boolean): RequestsState["opened"] {
  const earlier = days.find((d) => d.day < today)?.day;
  return Object.fromEntries(days.map((d) => [d.day, opened[d.day] ?? (every || d.day === today || d.day === earlier)]));
}

/** A fresh page one: it replaces its own days, everything older stays. */
export function takePage(project: string, page: RequestsPage, today = dayOf(Date.now())): void {
  const s = requestsState(project);
  const openEarlier = page.openEarlier ?? [];
  const from = page.days.at(-1)?.day ?? "";
  const fresh = new Map(openEarlier.map((r) => [r.key, r]));
  const kept = s.days.filter((d) => d.day < from).map((d) => ({ ...d, rows: d.rows.map((r) => fresh.get(r.key) ?? r) }));
  const days = [...page.days, ...kept];
  patchRequests(project, { loaded: true, failed: false, closed: page.closed, matched: page.matched, beside: page.beside, days, openEarlier, firstFrom: from, next: s.older && kept.length ? s.next : page.next, older: s.older && kept.length > 0, opened: { ...s.opened, ...decide(s.opened, days, today, !!queryOf(project)) } });
}

/** An older page joins at the bottom; its days are folded unless one is already the newest earlier day. */
export function takeOlder(project: string, page: RequestsPage, today = dayOf(Date.now())): void {
  const s = requestsState(project);
  const byDay = new Map(s.days.map((d) => [d.day, d]));
  for (const d of page.days) byDay.set(d.day, d);
  const days = newestFirst(byDay.values());
  patchRequests(project, { days, next: page.next, older: true, opened: { ...s.opened, ...decide(s.opened, days, today, !!queryOf(project)) } });
}

/** Reads page one into the store; a failure is noted there and thrown on. */
export async function readPageOne(project: string): Promise<RequestsPage> {
  try {
    const page = await readPage(project);
    takePage(project, page);
    return page;
  } catch (err) {
    patchRequests(project, { failed: true });
    throw err;
  }
}

/** "Show older": the next page, once at a time; a second call waits for the same one. */
export function loadOlder(project: string): Promise<void> {
  const running = loading.get(project);
  if (running) return running;
  const { next } = requestsState(project);
  if (!next) return Promise.resolve();
  const run = readOlder(project, next).finally(() => loading.delete(project));
  loading.set(project, run);
  return run;
}

async function readOlder(project: string, next: string): Promise<void> {
  patchRequests(project, { busy: true, moreFail: false });
  try {
    takeOlder(project, await readPage(project, { before: next }));
    patchRequests(project, { busy: false });
  } catch (err) {
    console.warn(`requests: older page before ${next} failed: ${err instanceof Error ? err.message : String(err)}`);
    patchRequests(project, { busy: false, moreFail: true });
  }
}

const isStillOpen = (r: RequestRow): boolean => r.state !== "done" && r.state !== "cancelled";

/** Every open request asked before today, once per key, newest first. */
export function openFromEarlier(s: Pick<RequestsState, "days" | "openEarlier" | "firstFrom">, today = dayOf(Date.now())): RequestRow[] {
  const rows = new Map<string, RequestRow>();
  for (const d of s.days) if (d.day < today && d.day >= s.firstFrom) for (const r of d.rows) rows.set(r.key, r);
  for (const r of s.openEarlier) if (dayOf(r.askedAt) < today) rows.set(r.key, r);
  return [...rows.values()].filter(isStillOpen).sort((a, b) => b.askedAt - a.askedAt);
}
