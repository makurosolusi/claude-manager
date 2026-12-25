// Which of the owner's messages each answer of a turn is for, so the chat can say "Answering: …" and "Replied"
// (docs/plans/chat-reply.md). The host follows each turn and keeps one line per ended turn beside the session, as turn.parts.store.ts
// does: ids only, never words. It stays as long as the transcript it explains. A turn not seen from its start leaves no line.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { parsePeer } from "../managers/peer.message.ts";
import type { TranscriptPage } from "../managers/transcript.read.ts";
import { ownWords } from "../policy/own.words.ts";
import { stripRef } from "../tasks/reply.line.ts";
import type { UiEvent } from "./chat.events.ts";
import type { KeptTurn } from "./host.condense.store.ts";
import { isRefusal } from "./host.condense.turns.ts";

/** Under his message. `reply`: the `mid` of the first answer to it. */
export type UserLink = { state: "replied"; reply: string } | { state: "read" } | { state: "unanswered" };
/** A row's link: his message's, or `app` on an answer of an app-started turn that names a task (`marks`). */
export type RowLink = UserLink | { state: "app" };

/** What a `turn_end` carries to the page: `answers` = [answer `mid`, uuid of his message], `users` by uuid, `app` = mids. */
export interface TurnLinks {
  answers: [string, string][];
  users: Record<string, UserLink>;
  app?: string[];
}

/** The stored line. `opener`: his message that began the turn, null when the app began it. `read`: his messages read in it. */
export interface TurnLine {
  opener: string | null;
  read: string[];
  answers: [string, string][];
  ok: boolean;
  at: number;
  app?: string[];
  /** A message sent again under a new uuid: its uuid in `read` → the others it was written under, which say the same. */
  also?: Record<string, string[]>;
}

/** Every uuid the message `uuid` was written under. */
const uuidsOf = (also: TurnLine["also"], uuid: string): string[] => [uuid, ...(also?.[uuid] ?? [])];

export function linksOf(line: TurnLine): TurnLinks {
  const answers = line.ok ? line.answers : [];
  const users: Record<string, UserLink> = {};
  for (const uuid of line.read) {
    const reply = answers.find(([, his]) => his === uuid)?.[0];
    const link: UserLink = !line.ok ? { state: "unanswered" } : reply ? { state: "replied", reply } : { state: "read" };
    for (const as of uuidsOf(line.also, uuid)) users[as] = link;
  }
  return { answers, users, ...(line.ok && line.app ? { app: line.app } : {}) };
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const dir = () => join(appDir(), "host", "turn-links");
const pathOf = (session: string): string | null => (ID_RE.test(session) ? join(dir(), `${session}.jsonl`) : null);

/** Keeps one ended turn of `session`. Throws on an I/O error. */
export function recordTurnLine(session: string, line: TurnLine): void {
  const path = pathOf(session);
  if (!path) throw new Error("record turn links: bad session id");
  assertTestWriteSafe(path);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
}

function readLines(session: string): TurnLine[] {
  const path = pathOf(session);
  if (!path) return [];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  return text.split("\n").filter(Boolean).flatMap((raw) => {
    try {
      const line = JSON.parse(raw) as TurnLine;
      return Array.isArray(line.read) && Array.isArray(line.answers) ? [line] : [];
    } catch {
      return []; // a line cut by a full disk or a kill: nothing is shown for that turn
    }
  });
}

/**
 * `page` with each row's `answers` and `link`, and his rows without their ref line. Run it after `withTurnParts`, whose offsets count
 * that line. Links that cannot be read are left out (logged, never fatal).
 */
export function withTurnLinks(page: TranscriptPage, session: string): TranscriptPage {
  const answers = new Map<string, string[]>(), users = new Map<string, UserLink>(), app = new Set<string>();
  try {
    for (const links of readLines(session).map(linksOf)) {
      for (const [mid, uuid] of links.answers) answers.set(mid, [...(answers.get(mid) ?? []), uuid]);
      for (const [uuid, link] of Object.entries(links.users)) users.set(uuid, link);
      for (const mid of links.app ?? []) app.add(mid);
    }
  } catch (err) {
    console.error(`transcript of ${session}: reading the turn links failed: ${(err as Error).message}`);
  }
  const items = page.items.map((m) => {
    if (m.role === "user") {
      const link = users.get(m.id);
      return { ...m, text: stripRef(m.text), ...(link ? { link } : {}) };
    }
    // Several rows can share a `mid`: only one with words says what it answers.
    if (m.role !== "assistant" || !m.mid || !m.text.trim()) return m;
    const to = answers.get(m.mid), link = app.has(m.mid) ? { state: "app" as const } : undefined;
    answers.delete(m.mid);
    app.delete(m.mid);
    return { ...m, ...(to ? { answers: to } : {}), ...(link ? { link } : {}) };
  });
  return { ...page, items };
}

interface Turn {
  read: string[];
  also: Record<string, string[]>;
  /** A turn of the app that goes on with messages of his → theirs in `read`. */
  stands: Record<string, string[]>;
  answers: [string, string][];
  marked: string[];
  /** The first answer with words, and what of his had been read by then. */
  first?: { mid: string; read: string[] };
}

/** Whether the turn written as `sent`, or echoed as `ev`, is a message of his. */
function his(sent: KeptTurn | undefined, ev: UiEvent): boolean {
  if (sent) {
    const text = sent.tail ? sent.text.slice(-sent.tail.chars) : sent.text;
    // Only what is provably his: an unmarked turn is not, another manager or the command line writes those too.
    return !parsePeer(text) && (!!sent.tail?.his || ownWords(text) !== null);
  }
  if (ev.type !== "user") return false;
  const text = ev.text.slice(ev.parts?.at ?? ev.parts?.brief?.[1] ?? 0);
  return !parsePeer(text) && (!!ev.parts?.his || ownWords(text) !== null);
}

/** Follows each chat's running turn. In memory only: after a host restart in mid-turn that turn is skipped. */
export class TurnLinkTracker {
  private readonly turns = new Map<string, Turn>();
  private readonly partial = new Set<string>();

  /** `id` was in the middle of a turn whose start this host did not see. */
  skip(id: string): void {
    this.partial.add(id);
  }

  /** The child of `id` is gone, and its turn with it. */
  drop(id: string): void {
    this.turns.delete(id);
    this.partial.delete(id);
  }

  /**
   * One event of `id`'s running turn; `sent` = the turns written and not ended, by uuid. At the turn's end the line is written and
   * `links` set on `ev` and on its copy in the replay ring. A failed write is logged and never fails the turn.
   */
  see(id: string, ev: UiEvent, session: string, sent: Record<string, KeptTurn> | undefined, log: (line: string) => void, ring?: { snapshot(): UiEvent[] }): void {
    if (ev.type === "turn_end") {
      const line = this.end(id, ev);
      if (!line) return;
      // `snapshot` hands out the stored events themselves, and the ring took this one just before.
      for (const e of [ev, ring?.snapshot().findLast((x) => x.type === "turn_end")]) if (e?.type === "turn_end") e.links = linksOf(line);
      try {
        recordTurnLine(session, line);
      } catch (err) {
        log(`manager ${id}: recording what its answers are for failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    const uuid = ev.type === "user" ? ev.uuid : ev.type === "lifecycle" ? ev.commandUuid : null;
    if (ev.type === "lifecycle" && ev.state === "cancelled") {
      const turn = this.turns.get(id);
      if (turn) turn.read = turn.read.filter((u) => !uuidsOf(turn.also, u).includes(ev.commandUuid));
    } else if (uuid && (ev.type === "user" || (ev.type === "lifecycle" && ev.state === "started"))) {
      const turn = this.turn(id);
      const mine = his(sent?.[uuid], ev);
      if (ev.type === "user" && ev.again?.length) this.sentAgain(turn, uuid, ev.again, mine, session);
      else if (mine && !turn.read.some((u) => uuidsOf(turn.also, u).includes(uuid))) turn.read.push(uuid);
    } else if (ev.type === "message" && ev.error === undefined && !isRefusal(ev) && ev.text.trim()) this.answer(this.turn(id), ev);
  }

  private turn(id: string): Turn {
    let turn = this.turns.get(id);
    if (!turn) this.turns.set(id, (turn = { read: [], also: {}, stands: {}, answers: [], marked: [] }));
    return turn;
  }

  /**
   * `uuid` carries what was written before under `again`. His own message stays the one he sees, the first of them. A turn of the app
   * going on with a broken request (host.condense.ts) stands for those of `again` that an earlier line knows as his.
   */
  private sentAgain(turn: Turn, uuid: string, again: string[], mine: boolean, session: string): void {
    const add = (shown: string, others: string[]) => {
      if (!turn.read.includes(shown)) turn.read.push(shown);
      turn.also[shown] = [...new Set([...(turn.also[shown] ?? []), ...others])].filter((u) => u !== shown);
    };
    if (mine) {
      turn.read = turn.read.filter((u) => u !== uuid);
      return add(again[0]!, [uuid, ...again]);
    }
    const stands = new Set<string>();
    for (const line of readLines(session)) {
      for (const shown of line.read) {
        const all = uuidsOf(line.also, shown);
        if (!all.some((u) => again.includes(u))) continue;
        add(shown, all);
        stands.add(shown);
      }
    }
    turn.stands[uuid] = [...stands];
  }

  private answer(turn: Turn, ev: Extract<UiEvent, { type: "message" }>): void {
    turn.first ??= { mid: ev.msgId, read: [...turn.read] };
    if (ev.marks?.length && !turn.marked.includes(ev.msgId)) turn.marked.push(ev.msgId);
    for (const ref of ev.refs ?? []) {
      // A mark counts only when it names exactly one message of his read in this turn.
      const named = /^[0-9a-f]{6}$/.test(ref) ? turn.read.filter((u) => uuidsOf(turn.also, u).some((as) => as.toLowerCase().startsWith(ref))) : [];
      if (named.length === 1 && !turn.answers.some(([mid, u]) => mid === ev.msgId && u === named[0])) turn.answers.push([ev.msgId, named[0]!]);
    }
  }

  private end(id: string, ev: Extract<UiEvent, { type: "turn_end" }>): TurnLine | null {
    const turn = this.turns.get(id);
    const partial = this.partial.has(id);
    this.drop(id);
    if (!turn || partial) return null;
    const began = ev.userMessageUuid;
    const stands = began ? turn.stands[began] : undefined;
    const opener = (began && turn.read.find((u) => uuidsOf(turn.also, u).includes(began))) || (stands?.length === 1 ? stands[0]! : null);
    // His message began the turn and nothing else of his had been read when the first answer came: that answer is for it.
    const { first } = turn;
    if (opener && first?.read.length === 1 && first.read[0] === opener && !turn.answers.some(([mid, u]) => mid === first.mid && u === opener)) {
      turn.answers.unshift([first.mid, opener]);
    }
    const app = opener ? [] : turn.marked;
    if (!turn.read.length && !app.length) return null;
    const stopped = !!ev.cut || ev.subtype === "interrupted" || ev.terminalReason === "interrupted" || ev.terminalReason === "aborted";
    return { opener, read: turn.read, answers: turn.answers, ok: !ev.isError && !stopped, at: Date.now(), ...(app.length ? { app } : {}), ...(Object.keys(turn.also).length ? { also: turn.also } : {}) };
  }
}
