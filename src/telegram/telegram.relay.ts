import type { UiEvent } from "../host/chat.events.ts";
import type { HostEvent } from "../host/host.types.ts";
import { classifyTurn, NO_UUID_REASON, sideEffectTools } from "../host/turn.error.classify.ts";
import { phoneChunk } from "./telegram.phone.ts";
import { asMarkdown } from "./telegram.text.ts";
import type { OutItem } from "./telegram.types.ts";

// Reply relay (M8): a Telegram message injected into a manager chat is followed through its turn. The owner gets a short
// ack when the turn runs long, then the manager's last non-empty main-session message, or a status line when the turn
// ends in an error or an interrupt. Worker output never goes out: it arrives as `worker` events, which are ignored here.

/** A turn still running this long after the message was injected gets a "working on it" ack. */
export const RELAY_ACK_MS = 20_000;
/** Telegram text of about three parts; a longer reply is cut with a pointer to the dashboard. */
export const RELAY_MAX_CHARS = 3 * 3900;
/** A tracked message whose turn never shows up is dropped after this long (the manager was stopped, forgotten, or never answered). */
export const RELAY_GIVE_UP_MS = 6 * 60 * 60_000;
export const RELAY_CUT_NOTE = "\n\n(continued in the dashboard)";
export const RELAY_ACK_TEXT = "Working on it…";
/** Events of a tracked turn kept to explain its failure (turn.error.classify.ts). */
export const RELAY_EVENTS_MAX = 50;

export interface RelayDeps {
  /** Queues a message to the owner (the outbox). */
  push: (item: OutItem) => void;
  /** Display name of a manager, for status lines. */
  nameOf: (managerId: string) => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** The paired owner's chat, or null when unpaired; `/more` is only served to the chat the rest was written for. */
  chatId?: () => number | null;
}

interface Track {
  managerId: string;
  uuid: string;
  /** The turn of this message started (its `user` event was seen). */
  active: boolean;
  /** The last non-empty main-session message of the turn so far. */
  last: string;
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
  /** Follows the turn of message `uuid`, just sent to `managerId`. */
  track(managerId: string, uuid: string): void;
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

const reply = (text: string): OutItem => ({ kind: "other", text, urgent: true });
export const MORE_HINT = "(more: send /more)";

/** Creates the relay. Every reply is a direct answer to the owner, so it goes out whatever kinds or quiet hours say. */
export function createRelay(d: RelayDeps): TelegramRelay {
  const setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const tracks = new Map<string, Track>();
  /** What is left of the last long answer, for the chat it went to. Dropped by a newer answer, a new turn, a failed or interrupted turn, or a changed chat (unpair). */
  let rest: { chat: number | null; text: string } | null = null;

  /** The first phone-sized part of an answer (marked for Markdown), with the pointer to /more when something is left. */
  const phone = (text: string): string => {
    const c = phoneChunk(text);
    rest = c.rest ? { chat: d.chatId?.() ?? null, text: c.rest } : null;
    return asMarkdown(c.rest ? `${c.head}\n\n${MORE_HINT}` : c.head);
  };

  const drop = (t: Track) => {
    clearTimer(t.ack);
    clearTimer(t.giveUp);
    tracks.delete(t.uuid);
  };
  const finish = (t: Track, text: string) => {
    drop(t);
    d.push(reply(text));
  };
  const ofManager = (id: string) => [...tracks.values()].filter((t) => t.managerId === id);

  function onTurnEnd(managerId: string, ev: Extract<UiEvent, { type: "turn_end" }>): void {
    const t = (ev.userMessageUuid ? tracks.get(ev.userMessageUuid) : undefined) ?? ofManager(managerId).find((x) => x.active);
    if (!t || t.managerId !== managerId) return;
    const name = d.nameOf(managerId);
    const interrupted = ev.subtype === "interrupted" || ev.terminalReason === "interrupted" || ev.terminalReason === "aborted";
    if (interrupted || ev.isError) rest = null;
    if (interrupted) return finish(t, `${name}: the turn was interrupted${t.last ? `. Last message:\n\n${relayText(t.last)}` : " before it answered."}`);
    if (ev.isError) {
      const result = { subtype: ev.subtype, text: ev.error?.text ?? "", errors: ev.error?.errors ?? [], terminalReason: ev.terminalReason };
      const f = classifyTurn({ result, events: t.events, tools: t.tools, exit: null, stderr: "", garbled: ev.garbled ?? 0, retried: t.retried, ...(ev.userMessageUuid ? {} : { noResend: NO_UUID_REASON }) });
      t.events = [];
      t.tools = [];
      // The host sends the turn again once: the owner hears why now, and the retried turn's answer (or failure) later.
      if (f.retry) return (t.retried = true, d.push(reply(`${name}: ${f.message}.`)));
      return finish(t, `${name}: the turn failed. ${f.message}.`);
    }
    finish(t, t.last ? phone(relayText(t.last)) : `${name} finished without a written answer.`);
  }

  return {
    track(managerId, uuid) {
      rest = null; // a new turn: the old answer's rest is stale
      const t: Track = { managerId, uuid, active: false, last: "", events: [], tools: [], retried: false, ack: undefined, giveUp: undefined };
      t.ack = setTimer(() => tracks.has(uuid) && d.push(reply(RELAY_ACK_TEXT)), RELAY_ACK_MS);
      t.giveUp = setTimer(() => drop(t), RELAY_GIVE_UP_MS);
      tracks.set(uuid, t);
    },
    onEvent(e) {
      if (!tracks.size) return;
      if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) {
        rest = null;
        for (const t of ofManager(e.managerId)) finish(t, `${d.nameOf(e.managerId)} stopped before it answered (${e.status}).`);
        return;
      }
      if (e.type !== "ev") return;
      const ev = e.ev as UiEvent;
      if (ev.type === "user") {
        const t = tracks.get(ev.uuid);
        if (t && t.managerId === e.managerId) t.active = true;
      } else if (ev.type === "message" || ev.type === "retry" || ev.type === "tool_result" || ev.type === "worker") {
        for (const t of ofManager(e.managerId)) {
          if (!t.active) continue;
          t.events = [...t.events, ev].slice(-RELAY_EVENTS_MAX);
          t.tools = [...new Set([...t.tools, ...sideEffectTools([ev])])];
        }
        const text = ev.type === "message" ? ev.text.trim() : "";
        if (!text) return;
        for (const t of ofManager(e.managerId)) if (t.active) t.last = text;
      } else if (ev.type === "turn_end") {
        onTurnEnd(e.managerId, ev);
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
      for (const t of [...tracks.values()]) drop(t);
    },
  };
}
