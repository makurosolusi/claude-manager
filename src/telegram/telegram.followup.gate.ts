import { sha256 } from "../storage/json.file.ts";
import { isStatusText, repeatForm } from "./telegram.status.text.ts";
export { isStatusText, withoutRecap } from "./telegram.status.text.ts";

// The way out for autonomous follow-ups (ones the owner did not just ask for: a promise notice, a finished result).
// Status never goes (telegram.status.text.ts; the owner asks with /status). A text already sent to the chat within
// FOLLOW_UP_DEDUPE_MS is a repeat, and a manager sends at most one follow-up per FOLLOW_UP_GAP_MS. A follow-up that may
// not go yet (its manager's gap, quiet hours, a full outbox) is held, and is marked sent (`onSent`) only once it went out.
// Sent hashes, each manager's last send and the held items are persisted (telegram.db `followUps`), so a host restart
// neither repeats, nor resets the rate, nor loses a held result. Direct replies to the owner never pass here.

/** An identical follow-up text is not sent to the same chat again within this long. */
export const FOLLOW_UP_DEDUPE_MS = 6 * 60 * 60_000;
/** Shortest gap between two autonomous follow-ups of one manager. */
export const FOLLOW_UP_GAP_MS = 10 * 60_000;
/** A held follow-up older than this is dropped (one log line): it is no news any more. */
export const HELD_MAX_MS = FOLLOW_UP_DEDUPE_MS;
/** Held follow-ups per manager; past it the oldest is dropped (one log line). */
const HELD_PER_MANAGER = 3;
/** Sent-text hashes kept (newest); older ones fall out of the dedupe window anyway. */
const HASHES_MAX = 200;
const HASH_LEN = 16;

export type Verdict = "send" | "status" | "repeat" | "capped";

/** One autonomous follow-up. `keys` and `exchange` go to `onSent` once it went out; `window`: only while the thread is followed. */
export interface FollowUpItem { managerId: string; text: string; dedupe?: string; keys?: string[]; exchange?: string; window?: boolean }
interface Held extends FollowUpItem { at: number }
interface GateDoc { sent: Record<string, number>; last: Record<string, number>; held: Held[] }

export interface FollowUpDeps {
  now: () => number;
  /** The paired chat's ref (`chatRefOf`); null when unpaired. */
  chatRef: () => string | null;
  /** The persisted state (JSON), or null. */
  load: () => string | null;
  save: (json: string) => void;
  log: (line: string) => void;
  /** "send" now, "wait" (quiet hours: keep it held) or "drop" (the channel or the done kind is off). */
  sendable: () => "send" | "wait" | "drop";
  /** Queues the text; false when the outbox did not take it (kept held). */
  push: (text: string, dedupe: string | undefined, managerId: string) => boolean;
  /** The manager's Telegram thread is still followed (a `window` item is dropped otherwise). */
  active: (managerId: string) => boolean;
  /** The item went out (or already had): its keys and exchange are recorded (telegram.follow.ts `sent`). */
  onSent: (item: FollowUpItem) => void;
}

export interface FollowUps {
  /** Status, repeat or rate verdict for `text` of `managerId` now. */
  verdict(managerId: string, text: string): Verdict;
  /** Offers a follow-up: status is dropped, anything else is held and sent as soon as it may. */
  offer(item: FollowUpItem): void;
  /** Sends what is held and may go now (the notifier's tick). */
  flush(): void;
  /** Held items (tests, diagnostics). */
  held(): readonly FollowUpItem[];
}

/** Creates the follow-up gate over its persisted state; an unreadable state is one log line and starts empty. */
export function createFollowUps(d: FollowUpDeps): FollowUps {
  let doc: GateDoc = { sent: {}, last: {}, held: [] };
  try {
    const raw = d.load();
    const j = raw ? (JSON.parse(raw) as Partial<GateDoc>) : {};
    const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, number>) : {});
    doc = { sent: obj(j.sent), last: obj(j.last), held: Array.isArray(j.held) ? j.held.filter((h) => h && typeof h.text === "string" && typeof h.managerId === "string") : [] };
  } catch (err) {
    d.log(`telegram: follow-up state reset: ${(err as Error).message}`);
  }
  const save = () => {
    try {
      d.save(JSON.stringify(doc));
    } catch (err) {
      d.log(`telegram: follow-up state not saved (in memory only until restart): ${(err as Error).message}`);
    }
  };
  const key = (text: string) => `${d.chatRef() ?? "-"}:${sha256(repeatForm(text)).slice(0, HASH_LEN)}`;
  const verdict = (managerId: string, text: string): Verdict => {
    const now = d.now();
    if (isStatusText(text)) return "status";
    const at = doc.sent[key(text)];
    if (at !== undefined && now - at < FOLLOW_UP_DEDUPE_MS) return "repeat";
    return now < (doc.last[managerId] ?? -Infinity) + FOLLOW_UP_GAP_MS ? "capped" : "send";
  };
  const record = (managerId: string, text: string) => {
    const now = d.now();
    doc.sent[key(text)] = now;
    doc.last[managerId] = now;
    doc.sent = Object.fromEntries(Object.entries(doc.sent).filter(([, at]) => now - at < FOLLOW_UP_DEDUPE_MS).sort((a, b) => a[1] - b[1]).slice(-HASHES_MAX));
    doc.last = Object.fromEntries(Object.entries(doc.last).filter(([, at]) => now - at < FOLLOW_UP_GAP_MS));
  };
  const drop = (h: Held, why: string) => {
    doc.held = doc.held.filter((x) => x !== h);
    if (why) d.log(`telegram: a held follow-up of ${h.managerId} was dropped: ${why}`);
  };

  /** Sends at most one held item per manager; false when sending must wait for everyone (quiet hours). */
  function flushManager(managerId: string): boolean {
    for (const h of doc.held.filter((x) => x.managerId === managerId)) {
      const v = verdict(managerId, h.text);
      if (v === "status") { drop(h, ""); continue; }
      if (v === "repeat") { drop(h, ""); d.onSent(h); continue; } // it went out before: its keys count as sent
      if (h.window && !d.active(managerId)) { drop(h, "the Telegram thread is no longer followed"); continue; }
      if (v === "capped") return true;
      const s = d.sendable();
      if (s === "wait") return false;
      if (s === "drop") { drop(h, ""); continue; }
      if (!d.push(h.text, h.dedupe, h.managerId)) return true; // the outbox did not take it: kept for the next tick
      record(managerId, h.text);
      drop(h, "");
      d.onSent(h);
      return true;
    }
    return true;
  }

  function flush(): void {
    const now = d.now();
    for (const h of doc.held.filter((x) => now - x.at > HELD_MAX_MS)) drop(h, "held too long");
    for (const id of [...new Set(doc.held.map((h) => h.managerId))]) if (!flushManager(id)) break;
    save();
  }

  return {
    verdict,
    offer(item) {
      if (isStatusText(item.text)) return;
      // A newer offer of the same promise or text replaces the held one, keeping its age.
      const same = doc.held.filter((h) => h.managerId === item.managerId && (h.text === item.text || (item.keys ?? []).some((k) => h.keys?.includes(k))));
      const at = Math.min(d.now(), ...same.map((h) => h.at));
      doc.held = [...doc.held.filter((h) => !same.includes(h)), { ...item, at }];
      const mine = doc.held.filter((h) => h.managerId === item.managerId);
      if (mine.length > HELD_PER_MANAGER) drop(mine[0]!, `more than ${HELD_PER_MANAGER} waiting`);
      flush();
    },
    flush,
    held: () => doc.held,
  };
}
