import type { UiEvent } from "../host/chat.events.ts";
import type { HostEvent } from "../host/host.types.ts";
import { classifyTurn, NO_UUID_REASON, sideEffectTools } from "../host/turn.error.classify.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import type { TelegramFollow } from "./telegram.follow.ts";
import type { PendingRecord, PendingStore } from "./telegram.pending.ts";
import { withoutRecap } from "./telegram.status.text.ts";
import { pickLang, t as notes } from "./telegram.lang.ts";
import { phoneChunk } from "./telegram.phone.ts";
import { createRunning } from "./telegram.running.ts";
import { asMarkdown } from "./telegram.text.ts";
import type { OutItem } from "./telegram.types.ts";

// Reply relay (M8): a Telegram message injected into a manager chat is followed through its turn. The owner gets a short
// ack when the turn runs long, then the turn's answer (`turnReply`), or a status line when the turn ends in an error or an
// interrupt. Worker output never goes out: it arrives as `worker` events, which are ignored here.
// Follow-up thread: while the manager is followed (telegram.follow.ts), a turn it starts by itself (a worker's completion
// notification) is relayed too, through the notifier (kind switch, quiet hours, rate): only its result, without a trailing
// status recap, never status, idle talk or a repeat (owner rule 2026-12-15). It counts as sent only once it went out, and it
// goes whole (the outbox splits it): an unread /more rest of an earlier reply is never replaced by a follow-up.

/** A turn still running this long after the message was injected gets a "working on it" ack. */
export const RELAY_ACK_MS = 5_000;
/** Telegram text of about three parts; a longer reply is cut with a pointer to the dashboard. */
export const RELAY_MAX_CHARS = 3 * 3900;
/** A tracked message whose turn never shows up is dropped after this long (the manager was stopped, forgotten, or never answered). */
export const RELAY_GIVE_UP_MS = 6 * 60 * 60_000;
export const RELAY_CUT_NOTE = "\n\n(continued in the dashboard)";
/** Events of a tracked turn kept to explain its failure (turn.error.classify.ts). */
export const RELAY_EVENTS_MAX = 50;
/** A turn's longest message counts as its result from this length on. */
export const SUBSTANTIAL_MIN = 200;
/** A last message at most this share of the result's length is a restatement (a stop hook's forced recap), not the answer. */
export const RESTATE_RATIO = 0.5;
/** Added to a follow-up sent while the rest of an earlier long reply still waits. */
export const MORE_STILL = "\n\n(/more still shows the rest of the earlier reply)";
/** A follow-up turn that says only this has no content for the phone (never a word that can be a real answer). */
const NOTHING_RE = /^(?:nothing (?:new )?to report|no (?:new )?updates?|(?:belum|tidak) ada (?:kabar|update) baru)[.!]?$/i;

export interface RelayDeps {
  /** Queues a message to the owner (the outbox). */
  push: (item: OutItem) => void;
  /** Display name of a manager, for status lines. */
  nameOf: (managerId: string) => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** The paired owner's chat, or null when unpaired; `/more` is only served to the chat the rest was written for. */
  chatId?: () => number | null;
  /** The follow-up thread; without it only the turn of each Telegram message is relayed. */
  follow?: Pick<TelegramFollow, "active" | "end" | "turn" | "seen" | "sent">;
  /**
   * Sends a follow-up (not a reply to an owner message): the host routes it through the notifier, so the kind switch and
   * quiet hours apply. A dashboard tab open on the manager does not hold it: only an owner message there ends the window.
   * The notifier calls `follow.sent(keys, exchange)` once it went out. Default: the outbox at once, not urgent.
   */
  followUp?: (managerId: string, text: string, sent: { keys: string[]; exchange: string }) => void;
  /** The configured owner language (`ownerLanguage`); null/unset = detect it from the owner's last message. */
  language?: () => string | null;
  now?: () => number;
  /** Sends a message to the manager again (the one re-ask of an unanswered question); a rejection is logged and ends the track. */
  resend?: (managerId: string, text: string, uuid: string) => void | Promise<void>;
  log?: (line: string) => void;
  /** Keeps each tracked message across a host restart (telegram.pending.ts); removed when its answer is sent or it is dropped. */
  persist?: Pick<PendingStore, "save" | "remove">;
}

/** A tracked owner message that is still waiting for its answer (for the silence watchdog). */
export interface PendingMessage { key: string; managerId: string; since: number }

interface Track {
  managerId: string;
  /** Stable id of the owner's message (its first uuid); `uuid` changes when the question is sent again. */
  key: string;
  since: number;
  /** The owner's words, for the one re-ask. */
  question: string;
  /** The question was already sent again once. */
  asked: boolean;
  uuid: string;
  /** The turn of this message started (its `user` event was seen). */
  active: boolean;
  /** The turn's non-empty main-session messages so far. */
  msgs: string[];
  /** The turn's events that explain a failure (API retries, tool calls and errors), newest RELAY_EVENTS_MAX. */
  events: UiEvent[];
  /** Side-effect tools the turn ran, kept whole (the event window may have dropped early calls). */
  tools: string[];
  /** The host already sent this turn again once (its failure was transient). */
  retried: boolean;
  ack: unknown;
  giveUp: unknown;
}

export interface TelegramRelay {
  /** Follows the turn of message `uuid` (the owner's `question`), just sent to `managerId`. */
  track(managerId: string, uuid: string, question?: string): void;
  /** Owner messages still waiting for an answer. */
  pending(): PendingMessage[];
  /** What the manager's running turn is about (its prompt, shortened); null when idle or unknown. */
  doing(managerId: string): string | null;
  /** The owner's language now. */
  lang(): "id" | "en";
  /** Follows a message stored before a host restart again (no ack: it is long past). */
  restore(rec: PendingRecord): void;
  /** The one re-ask of a restored message; nothing when it was asked already. */
  reask(key: string): void;
  /** Sends an answer found in the transcript after a restart, bound to the owner's `question`, with the delay note. */
  late(managerId: string, answer: string, question: string): void;
  onEvent(e: HostEvent): void;
  /** Sends the next part of the last long reply; false when nothing is waiting. */
  more(): boolean;
  /** Tracked messages. */
  size(): number;
  dispose(): void;
}

/** The reply as sent: cut past RELAY_MAX_CHARS with a note. */
export function relayText(text: string): string {
  const t = text.trim();
  return t.length <= RELAY_MAX_CHARS ? t : `${t.slice(0, RELAY_MAX_CHARS - RELAY_CUT_NOTE.length).trimEnd()}${RELAY_CUT_NOTE}`;
}

/**
 * What a turn answers: its last message, unless that is a short restatement of a longer result written earlier in the same
 * turn (a stop hook made the manager recap). Then the result goes, followed by the restatement when it adds something.
 */
export function turnReply(msgs: readonly string[]): string {
  const last = msgs.at(-1) ?? "";
  const main = msgs.reduce((a, b) => (b.length > a.length ? b : a), "");
  if (main === last || main.length < SUBSTANTIAL_MIN || last.length > main.length * RESTATE_RATIO) return last;
  return main.includes(last) ? main : `${main}\n\n${last}`;
}

const reply = (text: string): OutItem => ({ kind: "other", text, urgent: true });
export const MORE_HINT = "(more: send /more)";
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const interruptedOf = (ev: Extract<UiEvent, { type: "turn_end" }>) => ev.subtype === "interrupted" || ev.terminalReason === "interrupted" || ev.terminalReason === "aborted";

/** Creates the relay. Every reply is a direct answer to the owner, so it goes out whatever kinds or quiet hours say. */
export function createRelay(d: RelayDeps): TelegramRelay {
  const setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const tracks = new Map<string, Track>();
  /** Messages of the running untracked turn of a followed manager (a turn it started by itself). */
  const free = new Map<string, string[]>();
  /** What is left of the last long answer, for the chat it went to. Dropped by a newer answer, a new turn, a failed or interrupted turn, or a changed chat (unpair). */
  let rest: { chat: number | null; text: string } | null = null;
  const now = d.now ?? Date.now;
  const running = createRunning(now, (uuid) => tracks.has(uuid));
  let lastOwner = "";
  const lang = () => pickLang(d.language?.() ?? null, lastOwner), say = () => notes(lang());

  /** The one re-ask: tell the owner, send the question again quoted, and wait for the answer to that new message. */
  function askAgain(t: Track, name: string): void {
    t.asked = true;
    d.push(reply(say().unanswered()));
    if (t.active) d.follow?.turn(t.managerId, false);
    tracks.delete(t.uuid);
    t.uuid = crypto.randomUUID();
    t.active = false;
    t.msgs = [];
    tracks.set(t.uuid, t);
    save(t);
    const uuid = t.uuid;
    Promise.resolve(d.resend!(t.managerId, say().reask(t.question), uuid)).catch((err: unknown) => {
      d.log?.(`telegram: asking ${t.managerId} again failed: ${err instanceof Error ? err.message : String(err)}`);
      if (tracks.get(uuid) === t) finish(t, say().noAnswer(name));
    });
  }

  /** The first phone-sized part of an answer (marked for Markdown), with the pointer to /more when something is left. */
  const phone = (text: string): string => {
    const c = phoneChunk(text);
    rest = c.rest ? { chat: d.chatId?.() ?? null, text: c.rest } : null;
    return asMarkdown(c.rest ? `${c.head}\n\n${MORE_HINT}` : c.head);
  };
  /** The reply and each message it was made of count as sent (persisted hashes), so a later restatement is a repeat. */
  const remember = (managerId: string, text: string, msgs: readonly string[]) => d.follow?.sent(managerId, [text, ...msgs], text);

  const save = (t: Track) => d.persist?.save({ key: t.key, uuid: t.uuid, managerId: t.managerId, question: t.question, since: t.since, asked: t.asked });
  /** Stops following `t`; its stored copy goes too, unless `keep` (the host shuts down and the next one resumes it). */
  const drop = (t: Track, keep = false) => {
    clearTimer(t.ack);
    clearTimer(t.giveUp);
    tracks.delete(t.uuid);
    if (!keep) d.persist?.remove(t.key);
    if (t.active) d.follow?.turn(t.managerId, false);
  };
  const finish = (t: Track, text: string) => {
    drop(t);
    d.push(reply(text));
  };
  const ofManager = (id: string) => [...tracks.values()].filter((t) => t.managerId === id);

  /** Ends the tracked turn `ev` belongs to; false when it is no tracked turn. */
  function onTurnEnd(managerId: string, ev: Extract<UiEvent, { type: "turn_end" }>): boolean {
    const t = (ev.userMessageUuid ? tracks.get(ev.userMessageUuid) : undefined) ?? ofManager(managerId).find((x) => x.active);
    if (!t || t.managerId !== managerId) return false;
    free.delete(managerId);
    const name = d.nameOf(managerId);
    const last = t.msgs.at(-1) ?? "";
    const interrupted = interruptedOf(ev);
    if (interrupted || ev.isError) rest = null;
    if (interrupted) return finish(t, say().interrupted(name, last ? relayText(last) : "")), true;
    if (ev.isError) {
      const result = { subtype: ev.subtype, text: ev.error?.text ?? "", errors: ev.error?.errors ?? [], terminalReason: ev.terminalReason };
      const f = classifyTurn({ result, events: t.events, tools: t.tools, exit: null, stderr: "", garbled: ev.garbled ?? 0, retried: t.retried, ...(ev.userMessageUuid ? {} : { noResend: NO_UUID_REASON }) });
      t.events = [];
      t.tools = [];
      // The host sends the turn again once: the owner hears why now, and the retried turn's answer (or failure) later.
      if (f.retry) return (t.retried = true, d.push(reply(say().retrying(name, f.message, f.class)))), true;
      return finish(t, say().failed(name, f.message, f.class)), true;
    }
    const answer = turnReply(t.msgs);
    if (!answer && !t.asked && t.question && d.resend) return askAgain(t, name), true;
    if (answer) remember(managerId, answer, t.msgs);
    finish(t, answer ? phone(relayText(answer)) : say().noAnswer(name));
    return true;
  }

  /** A followed manager's own turn ended: its result (without a status recap) goes to the chat unless it is status, idle talk or a repeat. */
  function followUp(managerId: string, ev: Extract<UiEvent, { type: "turn_end" }>): void {
    const msgs = free.get(managerId);
    free.delete(managerId);
    if (!msgs?.length || ev.isError || interruptedOf(ev) || !d.follow?.active(managerId)) return;
    const full = turnReply(msgs);
    const text = withoutRecap(full);
    if (!text || NOTHING_RE.test(norm(text)) || d.follow.seen(managerId, text) || d.follow.seen(managerId, full)) return;
    // Whole (the outbox splits it), so a held follow-up never takes over an unread /more rest; the pointer says one waits.
    const body = asMarkdown(`${relayText(text)}${rest ? MORE_STILL : ""}`);
    const sent = { keys: [text, full, ...msgs], exchange: text };
    if (d.followUp) return d.followUp(managerId, body, sent);
    d.push({ kind: "other", text: body, urgent: false });
    d.follow.sent(managerId, sent.keys, sent.exchange);
  }

  /** Starts following a message; `ack` = say what the manager is busy with when the answer is late (not for a restored one). */
  function begin(r:PendingRecord, ack: boolean): void {
    if (r.question) lastOwner = r.question;
    const t: Track = { managerId: r.managerId, key: r.key, since: r.since, question: r.question, asked: r.asked, uuid: r.uuid, active: false, msgs: [], events: [], tools: [], retried: false, ack: undefined, giveUp: undefined };
    // Unanswered after RELAY_ACK_MS: say what the manager is busy with (the turn that was running when the message came in).
    if (ack) t.ack = setTimer(() => {
      if (tracks.get(t.uuid) !== t) return;
      const run = running.of(t.managerId);
      d.push(reply(say().ack({ doing: run?.text ?? null, elapsedMs: run ? now() - run.at : null })));
    }, RELAY_ACK_MS);
    t.giveUp = setTimer(() => drop(t), Math.max(0, RELAY_GIVE_UP_MS - (now() - t.since)));
    tracks.set(t.uuid, t);
    save(t);
  }

  return {
    track(managerId, uuid, question = "") {
      rest = null; // a new turn: the old answer's rest is stale
      begin({ managerId, key: uuid, uuid, since: now(), question, asked: false }, true);
    },
    restore: (rec) => begin(rec, false),
    reask(key) {
      const t = [...tracks.values()].find((x) => x.key === key);
      if (t && !t.asked && t.question && d.resend) askAgain(t, d.nameOf(t.managerId));
    },
    late(managerId, answer, question) {
      if (question) lastOwner = question;
      remember(managerId, answer, [answer]);
      d.push(reply(phone(`${say().delayed()}\n\n${relayText(answer)}`)));
    },
    pending: () => [...tracks.values()].map((t) => ({ key: t.key, managerId: t.managerId, since: t.since })),
    doing: (id) => running.of(id)?.text ?? null,
    lang,
    onEvent(e) {
      if (e.type === "ev") running.note(e.managerId, e.ev as UiEvent);
      const followed = "managerId" in e && (d.follow?.active(e.managerId) ?? false);
      if (!tracks.size && !followed) return;
      if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) {
        free.delete(e.managerId);
        if (!tracks.size) return;
        rest = null;
        for (const t of ofManager(e.managerId)) finish(t, say().stopped(d.nameOf(e.managerId), e.status));
        return;
      }
      if (e.type !== "ev") return;
      const ev = e.ev as UiEvent;
      if (ev.type === "user") {
        const t = tracks.get(ev.uuid);
        if (t && t.managerId === e.managerId && !t.active) {
          t.active = true;
          d.follow?.turn(e.managerId, true);
        }
        else if (followed && !isDeliveredPrompt(ev.text)) {
          d.follow!.end(e.managerId); // the owner took over in the dashboard or terminal
          free.delete(e.managerId);
        } else if (followed) free.set(e.managerId, []);
      } else if (ev.type === "message" || ev.type === "retry" || ev.type === "tool_result" || ev.type === "worker") {
        const live = ofManager(e.managerId).filter((t) => t.active);
        for (const t of live) {
          t.events = [...t.events, ev].slice(-RELAY_EVENTS_MAX);
          t.tools = [...new Set([...t.tools, ...sideEffectTools([ev])])];
        }
        const text = ev.type === "message" ? ev.text.trim() : "";
        if (!text) return;
        for (const t of live) t.msgs.push(text);
        if (!live.length && followed) free.set(e.managerId, [...(free.get(e.managerId) ?? []), text]);
      } else if (ev.type === "turn_end") {
        if (!onTurnEnd(e.managerId, ev)) followUp(e.managerId, ev);
      }
    },
    more() {
      const left = rest;
      rest = null;
      if (!left || left.chat !== (d.chatId?.() ?? null)) return false;
      d.push(reply(phone(left.text)));
      return true;
    },
    size: () => tracks.size,
    dispose() {
      for (const t of [...tracks.values()]) drop(t, true);
    },
  };
}
