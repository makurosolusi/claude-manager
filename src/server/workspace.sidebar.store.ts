import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { atomicWrite } from "./workspace.atomic.ts";
import { GROUP_COLORS, GROUP_ID, ISO_MAX, isGroupBg, LIMITS, trimSeen, type GroupColor, type SidebarDoc, type SidebarGroup } from "./workspace.sidebar.types.ts";

export { GROUP_COLORS, LIMITS, trimSeen };
export type { GroupColor, SidebarDoc, SidebarGroup };

// The Workspace projects sidebar's shared state (PLAN/workspace.projects-sidebar §6): groups, membership, manual order, pins and
// per-chat last-seen times, in one small JSON file of the app dir so it follows the owner across browsers and devices.
// Project keys are real folder paths on disk; the API turns them into page ids (privacy masking) on the way out and back.

export const SIDEBAR_FILE = "workspace-sidebar.json";
export const emptyDoc = (): SidebarDoc => ({ v: 1, groups: [], order: [], chatOrder: {}, member: {}, pins: [], pinnedChats: [], hidden: [], alias: {}, removed: [], seen: {} });

export const sidebarPath = (): string => join(appDir(), SIDEBAR_FILE);
export const etagOf = (text: string | undefined): string => (text === undefined ? "none" : new Bun.CryptoHasher("sha256").update(text).digest("hex").slice(0, 32));

const bad = (why: string): never => { throw new CliError(`workspace sidebar: ${why}`); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strList = (v: unknown, what: string, max: number, len: number): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((s) => typeof s !== "string" || !s || s.length > len)) bad(`${what} must be a list of non-empty strings up to ${len} characters`);
  return [...new Set(v as string[])].slice(0, max); // over the cap: the first ones stay (an older version allowed more)
};

/** Checks a document from the page or the file; throws a 400 CliError naming the first bad field. Dangling group refs are dropped. */
export function parseDoc(raw: unknown): SidebarDoc {
  if (!isObj(raw)) return bad("body must be a JSON object");
  if (raw.groups !== undefined && (!Array.isArray(raw.groups) || raw.groups.length > LIMITS.groups)) bad(`groups must be a list of at most ${LIMITS.groups}`);
  const groups: SidebarGroup[] = [];
  for (const g of (raw.groups as unknown[] | undefined) ?? []) {
    if (!isObj(g) || typeof g.id !== "string" || !GROUP_ID.test(g.id)) bad("every group needs an id of letters, digits, - or _");
    const { id, name, color } = g as Record<string, string>;
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed || trimmed.length > LIMITS.name) bad(`group ${id}: the name must be 1-${LIMITS.name} characters`);
    if (!GROUP_COLORS.includes(color as GroupColor)) bad(`group ${id}: colour must be one of ${GROUP_COLORS.join(", ")}`);
    if (groups.some((x) => x.id === id)) bad(`group ${id} is listed twice`);
    const bg = (g as Record<string, unknown>).bg;
    if (bg !== undefined && bg !== null && bg !== "" && !isGroupBg(bg)) bad(`group ${id}: bg must be a #rrggbb colour`);
    groups.push({ id: id!, name: trimmed, color: color as GroupColor, ...(isGroupBg(bg) ? { bg: bg.toLowerCase() } : {}) });
  }
  if (raw.member !== undefined && !isObj(raw.member)) bad("member must be an object of project to group id");
  const ids = new Set(groups.map((g) => g.id));
  const memberIn = Object.entries((raw.member as Record<string, unknown> | undefined) ?? {});
  const member = Object.fromEntries(memberIn.filter(([k, g]) => k && k.length <= LIMITS.key && typeof g === "string" && ids.has(g)).slice(0, LIMITS.projects)) as Record<string, string>;
  if (raw.seen !== undefined && !isObj(raw.seen)) bad("seen must be an object of chat id to time");
  const seenIn = Object.entries((raw.seen as Record<string, unknown> | undefined) ?? {});
  if (seenIn.some(([k, t]) => !k || k.length > LIMITS.chat || typeof t !== "string" || t.length > ISO_MAX)) bad("seen: chat ids up to 128 characters, times as ISO text");
  const seen = trimSeen(Object.fromEntries(seenIn) as Record<string, string>); // oldest look first out
  if (raw.alias !== undefined && !isObj(raw.alias)) bad("alias must be an object of project to display name");
  const aliasIn = Object.entries((raw.alias as Record<string, unknown> | undefined) ?? {});
  if (aliasIn.some(([k, n]) => !k || k.length > LIMITS.key || typeof n !== "string" || !n.trim() || n.trim().length > LIMITS.name)) bad(`alias: names must be 1-${LIMITS.name} characters`);
  const alias = Object.fromEntries(aliasIn.map(([k, n]) => [k, (n as string).trim()]).slice(0, LIMITS.projects));
  if (raw.chatOrder !== undefined && !isObj(raw.chatOrder)) bad("chatOrder must be an object of project to a list of chat ids");
  const chatOrderIn = Object.entries((raw.chatOrder as Record<string, unknown> | undefined) ?? {});
  if (chatOrderIn.some(([k]) => !k || k.length > LIMITS.key)) bad(`chatOrder: project keys up to ${LIMITS.key} characters`);
  // The page puts the project it edited last at the end (order.ts setChatOrder): over the cap, the most recent ones stay.
  const chatOrder = Object.fromEntries(chatOrderIn.slice(-LIMITS.orderedProjects).map(([k, list]) => [k, strList(list, `chatOrder of ${k}`, LIMITS.chatsPerProject, LIMITS.chat)]));
  return {
    v: 1, groups, member, seen, alias, chatOrder,
    removed: strList(raw.removed, "removed", LIMITS.projects, LIMITS.key),
    order: strList(raw.order, "order", LIMITS.projects, LIMITS.key),
    pins: strList(raw.pins, "pins", LIMITS.pins, LIMITS.key),
    pinnedChats: strList(raw.pinnedChats, "pinnedChats", LIMITS.pins, LIMITS.chat),
    hidden: strList(raw.hidden, "hidden", LIMITS.projects, LIMITS.key),
  };
}

function readText(): string | undefined {
  try {
    return readFileSync(sidebarPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`read ${SIDEBAR_FILE}: ${(err as Error).message}`);
  }
}

/** The stored document and its etag. A broken file reads as empty (logged): the sidebar must never stop the Workspace. */
export function loadSidebar(): { doc: SidebarDoc; etag: string } {
  const text = readText();
  if (text === undefined) return { doc: emptyDoc(), etag: etagOf(undefined) };
  try {
    return { doc: parseDoc(JSON.parse(text)), etag: etagOf(text) };
  } catch (err) {
    console.warn(`workspace: ${SIDEBAR_FILE} is unreadable, the sidebar starts empty: ${(err as Error).message}`);
    return { doc: emptyDoc(), etag: etagOf(text) };
  }
}

/** Thrown when `If-Match` names an older version than the file's. */
export class StaleSidebarError extends Error {}

/** Replaces the document when `ifMatch` is the current etag (all sync, so no other write can slip in); returns the new etag. */
export function saveSidebar(doc: SidebarDoc, ifMatch: string): string {
  const current = etagOf(readText());
  if (ifMatch !== current) throw new StaleSidebarError(`workspace sidebar changed since it was read (etag ${current})`);
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  atomicWrite(sidebarPath(), new TextEncoder().encode(text), { mode: 0o600 });
  return etagOf(text);
}

/** Takes `path` off the removed list (the owner opened that folder again). Same atomic write as a PUT; no-op when it is not listed or no file exists. */
export function unremoveProject(path: string): void {
  const text = readText();
  if (text === undefined) return;
  const { doc } = loadSidebar();
  if (!doc.removed.includes(path)) return;
  saveSidebar({ ...doc, removed: doc.removed.filter((p) => p !== path) }, etagOf(text));
}
