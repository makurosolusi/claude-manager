import type { Database } from "bun:sqlite";
import { SEEN_RECENTLY_MS } from "../people/people.send.ts";
import { sendRaw } from "./peers.chat.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "./peers.chat.types.ts";
import { getContact, listContacts, type Contact } from "./peers.contacts.ts";
import { buildDirectory, directoryAt, heardFrom, syncKey, type DirData } from "./peers.directory.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { mayReach } from "./peers.perms.ts";
import { hostSender } from "./peers.receipts.ts";
import { ctxDir } from "./peers.relay.ts";
import { OUTBOX_TTL_MS } from "./peers.send.ts";
import { newId } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// The host keeps the lists of managers of linked devices by itself: it asks an active contact for its list when there is none or it
// is old, and tells active contacts when this device's own list changed. It compares what is stored with what is wanted at every
// round, so a new link, an Accept, a host start and a device that comes back need no signal of their own. An answer ("dir") never
// leads to a question, a question is asked once and repeated only with growing gaps, and a device that is away has at most one
// question and one list waiting for it.

/** A stored list older than this is asked for again. */
export const DIRECTORY_STALE_MS = 3_600_000;
/** An unanswered question is repeated no sooner than this, then after twice as long each time, up to the longest gap. */
export const ASK_GAP_MS = 2 * 60_000;
export const ASK_GAP_MAX_MS = 6 * 3_600_000;
/** A contact is told of changes at most this often; changes in between go out together. */
export const TELL_GAP_MS = 30_000;

/** Per contact: when it was last asked, how often without an answer, whether it ever wrote here, and when it last got which list. */
interface SyncState { asked: number; tries: number; met: boolean; told: number; sig: string }
const FRESH: SyncState = { asked: 0, tries: 0, met: false, told: 0, sig: "" };

function readState(db: Database, device: string): SyncState {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(syncKey(device)) as { value: string } | null;
  if (!row) return FRESH;
  try {
    return { ...FRESH, ...(JSON.parse(row.value) as Partial<SyncState>) };
  } catch {
    return FRESH; // a damaged row only means it is asked and told once more; the next write replaces it
  }
}
const writeState = (db: Database, device: string, s: SyncState): void =>
  void db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(syncKey(device), JSON.stringify(s));

/** What others notice in a list: which managers there are, their names, and which have ended. Not the status or task, which change all day. */
const signature = (d: DirData): string =>
  String(Bun.hash(d.projects.flatMap((p) => p.managers.map((m) => JSON.stringify([p.project, m.handle, m.name, m.call, m.aliases, m.animal, m.status === "exited"]))).sort().join("\n")));

/** True when this contact is to be asked now. */
function askDue(s: SyncState, listAt: number | null, lastSign: number, now: number): boolean {
  if (s.asked <= (listAt ?? 0)) return listAt === null || now - listAt > DIRECTORY_STALE_MS; // no question is open
  const gap = Math.min(ASK_GAP_MS * 2 ** (s.tries - 1), ASK_GAP_MAX_MS);
  // Not seen since: the question still waits for it on the relay (or in the outbox), as long as those keep a message.
  return now - s.asked >= gap && (lastSign > s.asked || now - s.asked >= OUTBOX_TTL_MS);
}

/** The questions and lists due for one contact. What is decided is stored before anything is sent, so two rounds at once send it once. */
function dueFor(db: Database, me: Identity, c: Contact, managers: readonly LocalManager[] | null, now: number): Pick<ChatMsg, "k" | "data">[] {
  const listAt = directoryAt(db, c.deviceId);
  const heard = heardFrom(db, c.deviceId);
  const lastSign = Math.max(c.lastSeen ?? 0, heard.at);
  const before = readState(db, c.deviceId);
  let s = before;
  const out: Pick<ChatMsg, "k" | "data">[] = [];
  if (heard.at && !s.met) s = { ...s, met: true, tries: Math.min(s.tries, 1) }; // its first message: it knows us now, so the long gaps are over
  if (askDue(s, listAt, lastSign, now)) {
    s = { ...s, asked: now, tries: s.asked <= (listAt ?? 0) ? 1 : s.tries + 1 };
    out.push({ k: "dir?" });
  }
  // Until it answered or wrote, it may not have accepted this device, and would drop the list.
  if (managers && (listAt !== null || heard.at)) {
    const dir = buildDirectory(me, managers, true, (p) => mayReach(c, p, "dir"), c.trust === "mine");
    const sig = signature(dir);
    if (heard.asked > s.told) s = { ...s, told: now, sig }; // it asked: peers.answer.ts gives it this very list
    else if (sig !== s.sig && now - s.told >= TELL_GAP_MS && (lastSign > s.told || now - lastSign < SEEN_RECENTLY_MS)
      && !db.query("SELECT 1 FROM outbox WHERE to_device = ?").get(c.deviceId)) {
      s = { ...s, told: now, sig };
      out.push({ k: "dir", data: dir });
    }
  }
  if (s !== before) writeState(db, c.deviceId, s);
  return out;
}

/** One round over the active contacts: asks and tells what is due, and returns how many messages that made. A pending or blocked contact gets nothing. */
export async function syncDirectories(ctx: ChatCtx, db: Database, now = Date.now()): Promise<number> {
  const ids = listContacts(db).map((c) => c.deviceId);
  if (!ids.length) return 0;
  const me = await ensureIdentity(ctxDir(ctx));
  const managers = ctx.managers?.() ?? null;
  const from = hostSender(me.deviceId);
  let sent = 0;
  for (const device of ids) {
    const c = getContact(db, device); // read again: it may have been blocked or unlinked while another was served
    if (!c || c.blocked || c.state !== "active") continue;
    for (const part of dueFor(db, me, c, managers, now)) {
      const id = newId();
      try {
        await sendRaw(ctx, db, me, device, { v: 1, id, thread: id, members: [from.handle], from, ...part });
        sent++;
      } catch (err) {
        ctx.log?.(`peers: could not send ${part.k === "dir" ? "the list of managers to" : "the question for its managers to"} ${device}: ${(err as Error).message}`);
      }
    }
  }
  return sent;
}
