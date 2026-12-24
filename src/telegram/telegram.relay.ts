import type { UiEvent } from "../host/chat.events.ts";
import type { HostEvent } from "../host/host.types.ts";
import { BROKE_OFF } from "../host/connection.goon.ts";
import { classifyTurn, GOES_ON, NO_UUID_REASON, sideEffectTools, TOO_LONG_RE, WENT_ON_ONCE } from "../host/turn.error.classify.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import type { TelegramFollow } from "./telegram.follow.ts";
import type { PendingStore, RelayRecovery } from "./telegram.pending.ts";
import { withoutRecap } from "./telegram.status.text.ts";
import { pickLang, t as notes } from "./telegram.lang.ts";
import { plainMarkers } from "../voice/voice.plain.ts";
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
/** Longest text Claude Code's own "too long" line has. */
const REFUSAL_MAX_CHARS = 300;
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
  persist?: Pick<PendingStore, "save" | "remove">;
  /** The Listen button and spoken-note key of an answer (telegram.voice.send.ts). */
  voice?: (text: string, spoken: boolean) => Pick<OutItem, "buttons" | "dedupe">;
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
  /** He sent it as a voice note: the answer is also spoken. */
  spoken?: boolean;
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
  /** The conversation was too long for it: the host keeps it and sends it again by itself, maybe in another chat (host.condense.ts). "told": the host gave up, and he knows. */
  kept?: "waits" | "told" | "goOn"; // "goOn": it broke off with work done; the turn with the app's note answers it (connection.goon.ts)
  /** Stored before a host restart. */
  prior?: true;
  ack: unknown;
  giveUp: unknown;
}

export interface TelegramRelay extends RelayRecovery {
  /** Follows the turn of message `uuid` (the owner's `question`), just sent to `managerId`; `prior` = it was stored before a host restart (no ack). */
  track(managerId: string, uuid: string, question?: string, prior?: { key: string; since: number; asked: boolean; spoken?: boolean }, spoken?: boolean): void;
  /** Owner messages still waiting for an answer. */
  pending(): PendingMessage[];
  /** What the manager's running turn is about (its prompt, shortened); null when idle or unknown. */
  doing(managerId: string): string | null;
  /** The owner's language now. */
  lang(): "id" | "en";
  onEvent(e: HostEvent): void;
  /** Sends the next part of the last long reply; false when nothing is waiting. */
  more(): boolean;
  /** Tracked messages. */
  size(): number;
  dispose(): void;
}

/** The reply as sent: cut past RELAY_MAX_CHARS with a note. */
export function relayText(text: string, lang?: "id" | "en"): string {
  const t = plainMarkers(text, lang).trim();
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

const reply = (text: string, managerId: string): OutItem => ({ kind: "other", text, urgent: true, managerId, why: "answer" });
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
  /** Managers that broke off with work done and had no good turn since: a second break did not work out. */
  const wentOn = new Set<string>();
  /** What is left of the last long answer, for the chat it went to. Dropped by a newer answer, a new turn, a failed or interrupted turn, or a changed chat (unpair). */
  let rest: { chat: number | null; text: string; managerId: string } | null = null;
  const now = d.now ?? Date.now;
  const running = createRunning(now, (uuid) => tracks.has(uuid));
  let lastOwner = "";
  const lang = () => pickLang(d.language?.() ?? null, lastOwner), say = () => notes(lang());

  /** The one re-ask: tell the owner, send the question again quoted, and wait for the answer to that new message. */
  function askAgain(t: Track, name: string): void {
    t.asked = true;
    d.push(reply(say().unanswered(), t.managerId));
    if (t.active) d.follow?.turn(t.managerId, false);
    tracks.delete(t.uuid);
    t.uuid = crypto.randomUUID();
    t.active = false;
    t.msgs = [];
    tracks.set(t.uuid, t), d.persist?.save(t);
    const uuid = t.uuid;
    Promise.resolve(d.resend!(t.managerId, say().reask(t.question), uuid)).catch((err: unknown) => {
      d.log?.(`telegram: asking ${t.managerId} again failed: ${err instanceof Error ? err.message : String(err)}`);
      if (tracks.get(uuid) === t) finish(t, say().noAnswer(name));
    });
  }

  /** The first phone-sized part of an answer (marked for Markdown), with the pointer to /more when something is left. */
  const phone = (text: string, managerId: string): string => {
    const c = phoneChunk(text);
    rest = c.rest ? { chat: d.chatId?.() ?? null, text: c.rest, managerId } : null;
    return asMarkdown(c.rest ? `${c.head}\n\n${MORE_HINT}` : c.head);
  };
  /** The reply and each message it was made of count as sent (persisted hashes), so a later restatement is a repeat. */
  const remember = (managerId: string, text: string, msgs: readonly string[]) => d.follow?.sent(managerId, [text, ...msgs], text);

  const drop = (t: Track, keep = false) => {
    clearTimer(t.ack);
    clearTimer(t.giveUp);
    tracks.delete(t.uuid);
    if (!keep) d.persist?.remove(t.key);
    if (t.active) d.follow?.turn(t.managerId, false);
  };
  const finish = (t: Track, text: string, voice?: Pick<OutItem, "buttons" | "dedupe">) => {
    drop(t);
    d.push({ ...reply(text, t.managerId), ...voice });
  };
  const ofManager = (id: string) => [...tracks.values()].filter((t) => t.managerId === id);

  /** The host keeps this message and sends it again: he hears nothing, and the answer of that turn is the answer to it. */
  function keep(t: Track, kept: "waits" | "goOn" = "waits"): void {
    if (t.active) d.follow?.turn(t.managerId, false);
    Object.assign(t, { kept,active: false, msgs: [], events: [], tools: [], asked: true }); // `asked`: never asked again beside it, also after a host restart
    d.persist?.save(t);
  }
  /** Turn `uuid` of `managerId` brings kept messages again (`of` = the uuids they had): the first one is followed there, its answer is the others' too. */
  function comeBack(managerId: string, uuid: string, of: readonly string[]): void {
    const [t, ...rest] = of.flatMap((u) => tracks.get(u) ?? []);
    if (t && rest.some((x) => x.spoken)) t.spoken = true;
    rest.forEach((x) => drop(x));
    if (!t) return;
    tracks.delete(t.uuid);
    Object.assign(t, { managerId, uuid, kept: undefined });
    tracks.set(uuid, t), d.persist?.save(t);
  }

  /** Ends the tracked turn `ev` belongs to; false when it is no tracked turn. */
  function onTurnEnd(managerId: string, ev: Extract<UiEvent, { type: "turn_end" }>): boolean {
    const t = (ev.userMessageUuid ? tracks.get(ev.userMessageUuid) : undefined) ?? ofManager(managerId).find((x) => x.active);
    if (!t || t.managerId !== managerId) return false;
    free.delete(managerId);
    const name = d.nameOf(managerId);
    const last = t.msgs.at(-1) ?? "";
    const interrupted = interruptedOf(ev);
    if (interrupted || ev.isError) rest = null;
    if (interrupted) return finish(t, say().interrupted(name, last ? relayText(last, lang()) : "")), true;
    if (ev.isError) {
      const result = { subtype: ev.subtype, text: ev.error?.text ?? "", errors: ev.error?.errors ?? [], terminalReason: ev.terminalReason };
      const f = classifyTurn({ result, events: t.events, tools: t.tools, exit: null, stderr: "", garbled: ev.garbled ?? 0, retried: t.retried, ...(ev.userMessageUuid ? {} : { noResend: NO_UUID_REASON }) });
      if (f.class === "context") return keep(t), true;
      t.events = [];
      t.tools = [];
      // The host sends the turn again once: the owner hears why now, and the retried turn's answer (or failure) later.
      if (f.retry) return (t.retried = true, d.push(reply(say().retrying(name, f.message, f.class), managerId))), true;
      if (!f.message.includes(GOES_ON)) return finish(t, say().failed(name, f.message, f.class)), true;
      if (wentOn.has(managerId)) return finish(t, say().failed(name, f.message.replace(GOES_ON, WENT_ON_ONCE), f.class)), true;
      wentOn.add(managerId);
      keep(t, "goOn");
      return true;
    }
    const answer = turnReply(t.msgs);
    if (t.prior && last.length <= REFUSAL_MAX_CHARS && TOO_LONG_RE.test(last)) return keep(t), true; // read back from the transcript: a refusal, not an answer
    if (!answer && !t.asked && t.question && d.resend) return askAgain(t, name), true;
    if (answer) remember(managerId, answer, t.msgs);
    if (answer) finish(t, phone(relayText(answer, lang()), managerId), d.voice?.(relayText(answer, lang()), t.spoken === true));
    else finish(t, say().noAnswer(name));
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
    const body = asMarkdown(`${relayText(text, lang())}${rest ? MORE_STILL : ""}`);
    const sent = { keys: [text, full, ...msgs], exchange: text };
    if (d.followUp) return d.followUp(managerId, body, sent);
    d.push({ kind: "other", text: body, urgent: false, managerId });
    d.follow.sent(managerId, sent.keys, sent.exchange);
  }

  return {
    track(managerId, uuid, question = "", prior, spoken = prior?.spoken) {
      rest = null; // a new turn: the old answer's rest is stale
      if (question) lastOwner = question;
      const t: Track = { managerId, key: prior?.key ?? uuid, since: prior?.since ?? now(), question, asked: prior?.asked ?? false, uuid, active: false, msgs: [], events: [], tools: [], retried: false, ...(prior ? { prior: true as const } : {}), ...(spoken ? { spoken } : {}), ack: undefined, giveUp: undefined };
      // Unanswered after RELAY_ACK_MS: say what the manager is busy with (the turn that was running when the message came in).
      if (!prior) t.ack = setTimer(() => {
        if (tracks.get(t.uuid) !== t) return;
        const run = running.of(managerId);
        d.push(reply(say().ack({ doing: run?.text ?? null, elapsedMs: run ? now() - run.at : null }), managerId));
      }, RELAY_ACK_MS);
      t.giveUp = setTimer(() => drop(t), Math.max(0, RELAY_GIVE_UP_MS - (now() - t.since)));
      tracks.set(uuid, t);
      d.persist?.save(t);
    },
    reask: (key) => void [...tracks.values()].filter((t) => t.key === key && !t.asked && t.question && d.resend).forEach((t) => askAgain(t, d.nameOf(t.managerId))),
    pending: () => [...tracks.values()].filter((t) => t.kept !== "told").map((t) => ({ key: t.key, managerId: t.managerId, since: t.since })),
    doing: (id) => running.of(id)?.text ?? null,
    lang,
    onEvent(e) {
      if (e.type === "ev") running.note(e.managerId, e.ev as UiEvent);
      const followed = "managerId" in e && e.managerId != null && (d.follow?.active(e.managerId) ?? false);
      if (e.type === "ev" && (e.ev as UiEvent).type === "turn_end" && !(e.ev as Extract<UiEvent, { type: "turn_end" }>).isError) wentOn.delete(e.managerId);
      if (!tracks.size && !followed) return;
      if (e.type === "status" && e.manager?.lastError?.class === "context" && e.manager.lastError.next === "owner") {
        for (const t of ofManager(e.managerId)) if (t.kept === "waits") t.kept = "told", d.push(reply(say().kept(d.nameOf(t.managerId)), t.managerId));
      }
      if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) {
        free.delete(e.managerId);
        if (!tracks.size) return;
        rest = null;
        // His Stop drops the waiting note, so nothing will answer a message kept for it.
        for (const t of ofManager(e.managerId)) if (!t.kept || (t.kept === "goOn" && e.manager?.exit?.reason === "owner")) finish(t, say().stopped(d.nameOf(e.managerId), e.status));
        return;
      }
      if (e.type !== "ev") return;
      const ev = e.ev as UiEvent;
      if (ev.type === "user") {
        if (ev.again) comeBack(e.managerId, ev.uuid, ev.again);
        if (ev.text.includes(BROKE_OFF)) {
          const waiting = ofManager(e.managerId).filter((t) => t.kept === "goOn");
          // The note went ahead of a newer message of his: that one's answer covers the older.
          if (tracks.has(ev.uuid)) waiting.forEach((t) => drop(t));
          else comeBack(e.managerId, ev.uuid, waiting.map((t) => t.uuid));
        }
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
      d.push(reply(phone(left.text, left.managerId), left.managerId));
      return true;
    },
    size: () => tracks.size,
    dispose() {
      for (const t of [...tracks.values()]) drop(t, true);
    },
  };
}
