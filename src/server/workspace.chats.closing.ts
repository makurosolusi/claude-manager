import type { Database } from "bun:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { archiveSessions } from "../db/sessions.archive.repository.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { withWriteLock } from "../ingest/ingest.lock.ts";
import { atomicWrite } from "./workspace.atomic.ts";
import { transcriptMtime } from "./workspace.chats.trash.ts";
import { defaultCaller, type HostCaller } from "./workspace.http.ts";

// Open chats that were archived but not closed yet. Archive only marks a chat; its manager (name, session, robot, pin) stays with
// the host until the Undo time is over, so Undo has nothing to rebuild. The list is a small file: a dashboard that stops in
// between closes the chats on its next tick. Closing is the host's `forget`; no transcript or session file is touched here.

/** How long an archived chat stays open: the page's Undo (ACTION_TOAST_MS, 10 s) plus room for a slow answer. */
export const CLOSE_AFTER_MS = 20_000;
const CLOSING_FILE = "workspace-closing.json";
const NOT_FOUND = 404;

/** `id` is the manager, `sessionId` what was archived (they differ after `/clear`). */
export interface OpenChat { id: string; sessionId: string }
interface Closing extends OpenChat { closeAt: number }

export const closingPath = (): string => join(appDir(), CLOSING_FILE);
const isClosing = (v: unknown): v is Closing => {
  const c = v as Partial<Closing> | null;
  return typeof c?.id === "string" && typeof c.sessionId === "string" && typeof c.closeAt === "number";
};

/** The chats waiting to be closed; none when the file is missing. A broken file closes nothing (logged). */
export function closingChats(): Closing[] {
  try {
    const v: unknown = JSON.parse(readFileSync(closingPath(), "utf8"));
    return Array.isArray(v) ? v.filter(isClosing) : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`workspace: ${CLOSING_FILE} is unreadable, no archived chat is closed: ${(err as Error).message}`);
    return [];
  }
}

function save(list: readonly Closing[]): void {
  mkdirSync(appDir(), { recursive: true });
  atomicWrite(closingPath(), new TextEncoder().encode(`${JSON.stringify(list)}\n`), { mode: 0o600 });
}

/** Takes the chats of these sessions off the list: they were brought back, so they stay open. */
export function keepOpen(sessionIds: readonly string[]): void {
  const all = closingChats();
  const rest = all.filter((c) => !sessionIds.includes(c.sessionId));
  if (rest.length < all.length) save(rest);
}

/** Archives sessions; the `open` ones are closed once the Undo time is over. Call it under withWriteLock. Returns how many changed. */
export function archiveChats(db: Database, ids: readonly string[], open: readonly OpenChat[], now = new Date()): number {
  const archived = archiveSessions(db, ids, now);
  // A chat sync has not read yet has no row to mark: seed it (sync keeps archived_at on upsert), or it would come back by itself.
  const seed = db.query("INSERT OR IGNORE INTO sessions (id, archived_at) VALUES (?, ?)");
  for (const c of open) if (transcriptMtime(c.sessionId) !== null) seed.run(c.sessionId, now.toISOString());
  const again = new Set(open.map((c) => c.id));
  if (open.length) save([...closingChats().filter((c) => !again.has(c.id)), ...open.map(({ id, sessionId }) => ({ id, sessionId, closeAt: now.getTime() + CLOSE_AFTER_MS }))]);
  return archived;
}

/** Brought back some other way (the Sessions page, the CLI): the row is there without its archive mark. */
const broughtBack = (db: Database, sessionId: string): boolean => {
  const row = db.query<{ archived_at: string | null }, [string]>("SELECT archived_at FROM sessions WHERE id = ?").get(sessionId);
  return row !== null && row.archived_at === null;
};

/**
 * Sync-loop step: closes the archived chats whose Undo time is over. A stopped host keeps them for a later tick; any other
 * failure comes back as one sync warning, and the next tick tries again.
 */
export async function closeArchivedTick(db: Database, readOnly: boolean, now = new Date(), call: HostCaller = defaultCaller): Promise<string | null> {
  if (readOnly) return null;
  let failure: string | null = null;
  for (const c of closingChats().filter((x) => x.closeAt <= now.getTime())) {
    if (broughtBack(db, c.sessionId)) { keepOpen([c.sessionId]); continue; }
    try {
      await call({ verb: "forget", args: { managerId: c.id } });
    } catch (err) {
      if (err instanceof HostDownError) return failure;
      if (!(err instanceof HostCallError && err.status === NOT_FOUND)) { // 404: closed already
        failure = `close archived chat ${c.id}: ${(err as Error).message}`;
        continue;
      }
    }
    // A chat that worked on until now has activity after its archive mark, which reads as "not archived": mark it again.
    await withWriteLock(db, () => {
      if (closingChats().some((x) => x.id === c.id)) archiveSessions(db, [c.sessionId], now);
      keepOpen([c.sessionId]);
    });
  }
  return failure;
}
