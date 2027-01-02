// "Answer at once" (docs/plans/answer-at-once-build-t2801.md, W2a): which short sentence the app says after his message,
// so he never waits in silence, and that it says nothing once the manager spoke itself. Pure: every effect is injected.

import type { ToolUse, UiEvent } from "../host/chat.events.ts";
import type { Lang } from "../lang/lang.ts";
import type { AtOnceItem, AtOnceKind, Board, Records, Waiting } from "../voice/at.once.types.ts";
import { bareWord, followPrompt, namePrompt, picked, sentence, type Said } from "../voice/at.once.words.ts";
import { stepsOf } from "./at.once.records.ts";

/** Without words of the manager by then, he hears the neutral line. */
const NEUTRAL_MS = 4_000;
const NAME_MS = 2_500;
/** After his message was read: 15 s, 30 s later, 60 s later. */
const FOLLOW_MS = [15_000, 45_000, 105_000];
const WAITING_MAX = 5;
/** Tool calls kept of a turn; the steps are the last few of them. */
const CALLS_KEPT = 50;
/** Messages remembered, so one sent twice is handled once. */
const HANDLED_KEPT = 500;
const ALERT_MAX = 240;
/** A shorter word of his in an error's text says nothing about him. */
const TELLING_WORD = 4;

export interface SentMessage { managerId: string; uuid: string; text: string; at: number }

export interface AtOnceDeps {
  now(): number;
  after(ms: number, fn: () => void): () => void;
  enabled(): boolean;
  /** Null: his language is neither Indonesian nor English. */
  lang(): Lang | null;
  /** The chat's events: first a replay of the newest ones, then live. `gone`: the connection ended. */
  subscribe(managerId: string, onEvent: (e: UiEvent) => void, gone: () => void): () => void;
  /** From the host's record. `busy`: a turn ran when he sent it. `asks`: an approval or a question of the manager is open. */
  state(managerId: string): Promise<{ busy: boolean; asks: boolean; helpers: number } | null>;
  board(managerId: string, now: number): Board | null;
  /** True: the quick path of a Conversation already answered these words or moved his Mac for them. */
  settled(managerId: string, text: string): Promise<boolean>;
  name(managerId: string, prompt: string, ms: number): Promise<string | null>;
  store: { add(managerId: string, item: AtOnceItem): void; drop(managerId: string, after: string): void };
  /** Without `ownerAt` the sentence does not count for "Response speed". */
  say(managerId: string, text: string, ownerAt?: number): Promise<boolean>;
  alert(managerId: string, text: string): void;
  log(line: string): void;
}

/** One message of his without words of the manager since. */
interface Wait {
  m: SentMessage;
  lang: Lang;
  read: boolean;
  over: boolean;
  /** It got its first sentence. */
  told: boolean;
  /** `settled` has not answered: a Conversation may be moving his Mac for these words. */
  settling: boolean;
  /** The time of the neutral line has passed. */
  late: boolean;
  /** Follow-ups may come: it is no bare yes or no, and nothing of the manager waits for one. */
  follows: boolean;
  /** Unset once it was answered from the records: then nothing is thought about for it. */
  listed: boolean;
  part: string | null;
  think: boolean;
  /** Every part he heard for it. */
  named: string[];
  /** The "still working on it" sentence was said. */
  repeated: boolean;
  timers: (() => void)[];
}

/** The turn that runs. `since` null: its start was not seen. */
interface Turn { since: number | null; calls: ToolUse[] }

interface Chat {
  id: string;
  /** In the order he sent them. */
  waits: Wait[];
  turn: Turn;
  /** Messages read before `sent` told of them; true: the manager spoke since. */
  early: Map<string, boolean>;
  /** His words here, only to keep them out of the log. */
  said: string;
  closed: boolean;
  release: (() => void) | null;
}

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** An error's message, or only its name when words of `said` are in it. `said` null: they are not known. */
function why(err: unknown, said: string | null): string {
  const { name, message } = err instanceof Error ? err : { name: "Error", message: String(err) };
  const inIt = new Set(wordsIn(message));
  const his = said === null || wordsIn(said).some((w) => (w.length >= TELLING_WORD || /\d/.test(w)) && inIt.has(w));
  return his ? name : message;
}

/** When the host saw the event (chat.process.ts stamps each): in a replay that is not now. */
const seenAt = (e: UiEvent, now: number): number => (e as { at?: number }).at ?? now;

function alertText(text: string, now: number): string {
  const d = new Date(now);
  const time = [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
  const line = (said: string) => `App already told the owner for you at ${time}: "${said}". Not an answer: go on from there, don't repeat it.`;
  const room = ALERT_MAX - line("").length;
  return line(text.length > room ? `${text.slice(0, room - 1)}…` : text);
}

export function createAtOnce(d: AtOnceDeps): { sent(m: SentMessage): void; takenBack(managerId: string, uuid: string): void; stop(): void } {
  const chats = new Map<string, Chat>();
  const handled = new Set<string>();
  /** The last sentence per chat. */
  const last = new Map<string, string>();
  let stopped = false;

  const failed = (what: string, managerId: string, said: string | null) => (err: unknown): void =>
    d.log(`at once: ${what} (${managerId}): ${why(err, said)}`);

  function attempt(what: string, managerId: string, said: string | null, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      failed(what, managerId, said)(err);
    }
  }

  function handle(uuid: string): void {
    handled.add(uuid);
    if (handled.size > HANDLED_KEPT) handled.delete(handled.values().next().value!);
  }

  // Waits and the subscription

  function close(c: Chat): void {
    for (const w of c.waits.splice(0)) finish(w);
    c.closed = true;
    if (chats.get(c.id) === c) chats.delete(c.id);
    const release = c.release;
    c.release = null;
    if (release) attempt("letting go of the chat's events", c.id, c.said, release);
  }

  function finish(w: Wait): void {
    w.over = true;
    for (const cancel of w.timers.splice(0)) cancel();
  }

  function end(c: Chat, w: Wait): void {
    finish(w);
    c.waits = c.waits.filter((x) => x !== w);
    if (!c.waits.length) close(c);
  }

  function open(c: Chat): void {
    attempt("following the chat", c.id, c.said, () => {
      try {
        c.release = d.subscribe(
          c.id,
          (e) => void (c.closed || onEvent(c, e)),
          () => {
            if (c.closed) return;
            d.log(`at once: the connection to the chat ended (${c.id}); nothing more is said for what waits there`);
            close(c);
          },
        );
      } catch (err) {
        close(c);
        throw err;
      }
    });
    // It may have ended before there was something to release.
    if (c.closed) close(c);
  }

  // What the manager does

  function onEvent(c: Chat, e: UiEvent): void {
    switch (e.type) {
      case "lifecycle":
        if (e.state === "started") {
          c.turn = { since: seenAt(e, d.now()), calls: [] };
          read(c, e.commandUuid);
        } else if (e.state === "cancelled") {
          const w = c.waits.find((x) => x.m.uuid === e.commandUuid);
          if (w) end(c, w);
        }
        return;
      case "user":
        for (const uuid of [e.uuid, ...(e.again ?? [])]) read(c, uuid);
        return;
      case "delta":
        if (e.kind === "text" && e.text.trim()) answered(c);
        return;
      case "message":
        c.turn.calls = [...c.turn.calls, ...e.toolUses].slice(-CALLS_KEPT);
        if (e.text.trim()) answered(c);
        return;
      case "turn_end":
        c.turn = { since: null, calls: [] };
        // A child that echoes no messages names his only here.
        if (e.userMessageUuid) read(c, e.userMessageUuid);
        answered(c);
    }
  }

  function read(c: Chat, uuid: string): void {
    const w = c.waits.find((x) => x.m.uuid === uuid);
    if (!w) {
      if (!c.early.has(uuid)) c.early.set(uuid, false);
      return;
    }
    if (w.read) return;
    w.read = true;
    for (const ms of FOLLOW_MS) w.timers.push(d.after(ms, () => void follow(c, w).catch(failed("a follow-up", c.id, c.said))));
  }

  /** The manager spoke, or its turn ended: every message read before has what it waited for. */
  function answered(c: Chat): void {
    for (const uuid of c.early.keys()) c.early.set(uuid, true);
    for (const w of c.waits.filter((x) => x.read)) end(c, w);
  }

  // What he hears

  /** Only his newest message is spoken for. */
  const current = (c: Chat, w: Wait): boolean => !w.over && c.waits.at(-1) === w;

  function show(c: Chat, w: Wait, kind: AtOnceKind, what: Said): void {
    const now = d.now();
    const text = sentence(what, w.lang, now, last.get(c.id) ?? null);
    const said = `${c.said}\n${text}`;
    w.told = true;
    last.set(c.id, text);
    attempt("keeping the sentence", c.id, said, () =>
      d.store.add(c.id, { id: crypto.randomUUID(), after: w.m.uuid, text, at: new Date(now).toISOString(), kind }));
    // A follow-up answers nothing he just sent: timed from his message it would read as a slow answer.
    const ownerAt = kind === "follow" ? undefined : w.m.at;
    void (async () => d.say(c.id, text, ownerAt))().catch(failed("speaking the sentence", c.id, said));
    attempt("telling the manager", c.id, said, () => d.alert(c.id, alertText(text, now)));
  }

  const waitingOf = (w: Wait): Waiting => ({ uuid: w.m.uuid, part: w.part, think: w.think, words: w.m.text, since: w.m.at });

  /** Once its time has passed and the quick path did not take his words; whichever comes last brings it. */
  function neutral(c: Chat, w: Wait): void {
    if (w.late && !w.settling && !w.told && current(c, w)) show(c, w, "neutral", { say: "neutral" });
  }

  async function begin(c: Chat, w: Wait): Promise<void> {
    let settled = false;
    try {
      settled = await d.settled(c.id, w.m.text);
    } finally {
      w.settling = false;
      if (!settled) neutral(c, w);
    }
    if (w.over) return;
    if (settled) return end(c, w);
    const state = await d.state(c.id);
    if (!state || state.asks || bareWord(w.m.text)) return;
    w.follows = true;
    const due = () => current(c, w) && !w.told;
    if (w.late || !due()) return;
    const now = d.now();
    const turn = c.turn;
    const records: Records = {
      waiting: c.waits.filter((x) => x !== w && x.listed).slice(-WAITING_MAX).map(waitingOf),
      steps: stepsOf(turn.calls),
      board: d.board(c.id, now),
      helpers: state.helpers,
    };
    const answer = await d.name(c.id, namePrompt({ lang: w.lang, records, text: w.m.text, now }), NAME_MS);
    if (!due() || answer === null) return;
    const pick = picked(answer, w.m.text);
    switch (pick.do) {
      case "look":
      case "think":
        w.part = pick.part;
        w.think = pick.do === "think";
        w.named.push(pick.part);
        if (pick.do === "look" && state.busy) return show(c, w, "busy", { say: "busy", part: pick.part });
        return show(c, w, "named", { say: pick.do, part: pick.part });
      case "now": {
        // Only a step that still runs can be named.
        const part = records.steps.length && turn === c.turn ? pick.part : null;
        if (part) w.named.push(part);
        return fromRecords(c, w, { say: "now", part, since: turn.since, helpers: state.helpers });
      }
      case "about": {
        const what = pointed(c, records, pick.mark);
        return what ? fromRecords(c, w, what) : undefined;
      }
      case "open":
        return records.board ? fromRecords(c, w, { say: "open", board: records.board, working: workingOn(c, records) }) : undefined;
    }
  }

  /** The part of the oldest other message that still waits, unless a line of the board is called that. */
  function workingOn(c: Chat, { waiting, board }: Records): string | null {
    const part = waiting.find((x) => x.part && c.waits.some((y) => y.m.uuid === x.uuid))?.part;
    return part && !board?.lines.some((l) => l.label.toLowerCase() === part.toLowerCase()) ? part : null;
  }

  function fromRecords(c: Chat, w: Wait, what: Said): void {
    w.listed = false;
    show(c, w, "state", what);
  }

  /** The line of the records behind `mark`; null for none, or when the manager spoke about it meanwhile. */
  function pointed(c: Chat, { waiting, board }: Records, mark: string): Said | null {
    const at = Number(mark.slice(1)) - 1;
    if (mark.startsWith("T")) {
      const line = board?.lines[at];
      return line ? { say: "task", line } : null;
    }
    const item = waiting[at];
    return item && c.waits.some((x) => x.m.uuid === item.uuid) ? { say: "waiting", item } : null;
  }

  async function follow(c: Chat, w: Wait): Promise<void> {
    if (!w.follows || !current(c, w)) return;
    // An approval or a question may have opened since: then the manager waits for him, not he for it.
    const state = await d.state(c.id);
    if (!state || state.asks || !current(c, w)) return;
    const steps = stepsOf(c.turn.calls);
    if (steps.length) {
      const prompt = followPrompt({ lang: w.lang, text: w.m.text, named: w.named, steps });
      const answer = await (async () => d.name(c.id, prompt, NAME_MS))().catch((err: unknown) => {
        failed("naming the step", c.id, c.said)(err);
        return null;
      });
      if (!current(c, w)) return;
      const pick = picked(answer ?? "", w.m.text);
      if ((pick.do === "look" || pick.do === "now") && !w.named.some((p) => p.toLowerCase() === pick.part.toLowerCase())) {
        w.named.push(pick.part);
        return show(c, w, "follow", { say: "follow", part: pick.part });
      }
    }
    if (!w.part || w.repeated) return;
    w.repeated = true;
    show(c, w, "follow", { say: "waiting", item: waitingOf(w) });
  }

  function start(m: SentMessage, lang: Lang): void {
    const known = chats.get(m.managerId);
    const c: Chat = known ?? { id: m.managerId, waits: [], turn: { since: null, calls: [] }, early: new Map(), said: "", closed: false, release: null };
    const w: Wait = { m, lang, read: false, over: false, told: false, settling: true, late: false, follows: false, listed: true, part: null, think: false, named: [], repeated: false, timers: [] };
    c.said += `\n${m.text}`;
    c.waits.push(w);
    if (!known) {
      chats.set(c.id, c);
      open(c);
    } else if (c.early.has(m.uuid)) {
      if (c.early.get(m.uuid)) end(c, w);
      else read(c, m.uuid);
    }
    if (w.over) return;
    const left = Math.min(NEUTRAL_MS, Math.max(0, m.at + NEUTRAL_MS - d.now()));
    w.timers.push(d.after(left, () => {
      w.late = true;
      neutral(c, w);
    }));
    void begin(c, w).catch(failed("naming what he asked", c.id, c.said));
  }

  return {
    sent(m) {
      if (stopped || handled.has(m.uuid)) return;
      handle(m.uuid);
      attempt("starting on his message", m.managerId, m.text, () => {
        const lang = d.enabled() ? d.lang() : null;
        if (lang && !m.text.trimStart().startsWith("/")) start(m, lang);
      });
    },
    takenBack(managerId, uuid) {
      handle(uuid);
      const c = chats.get(managerId);
      const w = c?.waits.find((x) => x.m.uuid === uuid);
      if (c && w) end(c, w);
      attempt("dropping the sentences of a message he took back", managerId, c?.said ?? null, () => d.store.drop(managerId, uuid));
    },
    stop() {
      stopped = true;
      for (const c of [...chats.values()]) close(c);
      last.clear();
    },
  };
}
