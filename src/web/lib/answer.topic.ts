import { onlyMarks, withoutMarks } from "../../attachments/picture.marks.ts";
import type { Topic } from "../../board/board.types.ts";
import type { MessageFate } from "../../board/journey.types.ts";
import { sectionsOf } from "../../managers/topic.mark.ts";
import { splitReply } from "../../tasks/reply.line.ts";
import { topicOfRun, topicOfStep } from "@/components/topic.tag.tsx";
import { piecesOf, type Called, type Piece, type TopicItem } from "./answer.topic.pieces.ts";
import type { Voice } from "./answer.voice.ts";
import { gist } from "./chat.reply.ts";
import { cutOnWord } from "./picture.words.ts";

// What each text of an answer is about: one of the owner's requests, a message of his, or not known. Only facts count, never the
// nearest guess (docs/plans/topic-every-bubble-t2764.md, decisions 2 to 5). Pure.

export { sectionsOf };

/** What a text is about. `pending`: the running turn's newest text, whose own calls may still say it. */
export type TextTopic =
  | { kind: "request"; topic: Topic }
  | { kind: "message"; topic?: undefined; uuid: string; start: string }
  | { kind: "none"; topic?: undefined; pending?: true };

/** A piece of one text about one thing. */
export type TopicPart = TextTopic & { text: string };

/** What one call is about: the requests it names, else (`note`) the one of the text in the same answer, or before it while no other is in play. */
interface CallAbout { named: readonly Topic[]; note?: Topic }

/** What one message is about: the pieces of each of its texts and its calls, and every request it has something to do with. */
export interface About { texts: TopicPart[][]; calls: Map<string, CallAbout>; ids: Set<number>; key: string }

/** The tasks an answer's own words are about; what its calls did is not counted. */
export const tasksSaid = (about: About | undefined): Topic[] => [...new Map(about?.texts.flat().flatMap((p) => (p.topic ? [[p.topic.id, p.topic] as const] : []))).values()];

/** The task a sent message of his replies about, when the page knows it. */
export function repliedTopic(topics: readonly Topic[] | undefined, text: string): Topic | undefined {
  const task = splitReply(text).reply?.task;
  return task ? topicOfStep(topics, String(task)) : undefined;
}

/** Enough of his message to know it by. */
const START_CHARS = 60;
/** How a message of his starts, cut on a word. Picture marks say nothing beside his words; alone they are all there is to know it by. */
export const startOf = (said: string): string => cutOnWord(gist(onlyMarks(said) ? said.replace(/[[\]]/g, "") : withoutMarks(said)), START_CHARS);

/** A text that asks him something: a line that ends with a question mark. */
export const asks = (text: string): boolean => /\?[\s"')\]*_]*$/m.test(text);

/** A paragraph that opens with "Technical detail:" or "Detail teknis:", bold or not. */
const TECHNICAL = /^(\*\*|__)?(technical details?|detail teknis)(\*\*|__)?\s*:/i;

/** One block of a report: `text` is what it shows, `full` what a reply quotes. */
export interface ReportBlock { topic?: Topic; text: string; full: string }

/** A report's parts as blocks, neighbours about one request joined; the technical last paragraph of the report is its `foot`. */
export function reportBlocks(parts: readonly TopicPart[]): { blocks: ReportBlock[]; foot?: string } {
  const blocks: ReportBlock[] = [];
  for (const { topic, text } of parts) {
    const last = blocks.at(-1);
    if (last && last.topic?.id === topic?.id) last.text = last.full = [last.full, text].filter(Boolean).join("\n\n");
    else blocks.push({ topic, text, full: text });
  }
  const end = blocks.at(-1);
  const paragraphs = end?.text.split(/\n[ \t\r]*\n/) ?? [];
  const foot = paragraphs.at(-1)?.trim();
  if (!end || !foot || !TECHNICAL.test(foot)) return { blocks };
  end.text = paragraphs.slice(0, -1).join("\n\n").trim();
  return { blocks: end.topic || end.text ? blocks : blocks.slice(0, -1), foot };
}

/** Words that say nothing about which request is meant; "not" and "tidak" do, so they are not here. */
const FILLER = new Set("a an the and or of for to in on with at by is are dan atau yang di ke dari untuk dengan pada itu ini".split(" "));
/** The share of the shorter text's words that must stand in the other for both to say the same. */
const SAME_SHARE = 2 / 3;

const meaning = (text: string): Set<string> => new Set((text.replace(/^\s*\[?T-\d+\]?/i, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !FILLER.has(w)));

/** A section's own first line goes when it is a heading that says about the same as the name shown over it. */
export function withoutName(text: string, name: string): string {
  const [head = "", ...rest] = text.split("\n");
  const heading = /^#{1,4}[ \t]+(.*?)[ \t\r]*$/.exec(head)?.[1];
  if (heading === undefined) return text;
  const [shorter, longer] = [meaning(heading), meaning(name)].sort((a, b) => a.size - b.size) as [Set<string>, Set<string>];
  const shared = [...shorter].filter((w) => longer.has(w)).length;
  return shorter.size && shared >= shorter.size * SAME_SHARE ? rest.join("\n").trim() : text;
}

/** A request stays in play for this many texts after a fact named it. */
const IN_PLAY_TEXTS = 40;
const NONE: TextTopic = { kind: "none" };

/** The requests some task numbers belong to; a number the page does not know keeps a place of its own (below zero), without a request. */
type Named = Map<number, Topic | undefined>;
const only = (named: Named): TextTopic => { const [topic] = named.values(); return named.size === 1 && topic ? { kind: "request", topic } : NONE; };

const idOf = (t: TextTopic): string => (t.kind === "request" ? `T-${t.topic.id}` : t.kind === "message" ? t.uuid : "");
/** What all of them are about; none when they differ or one is not known. */
const agreed = (all: readonly TextTopic[]): TextTopic => (new Set(all.map(idOf)).size === 1 ? all[0]! : NONE);

/** What a turn named so far. `his`: requests known only from his own message, which counts alone when no other is in play. */
interface Turn { named: Named; his: Named; messages: Map<string, TextTopic>; strange: boolean }
const newTurn = (): Turn => ({ named: new Map(), his: new Map(), messages: new Map(), strange: false });

/** The requests that were open when the first of `items` came; an older host does not say since when, so each of its requests may have been. */
function openAt(topics: readonly Topic[], items: readonly TopicItem[]): Topic[] {
  const first = items.map((m) => m.at ?? Date.parse(m.ts ?? "")).find((ms) => ms > 0);
  return topics.filter((t) => (first === undefined ? t.to === undefined : (t.from ?? 0) <= first && (t.to ?? Infinity) >= first));
}

export interface TopicFacts {
  tools?: Record<string, Called>;
  voices?: ReadonlyMap<string, readonly Voice[]>;
  /** Which request each message of his was filed under. */
  fates?: readonly MessageFate[];
  /** A turn is being written. */
  running?: boolean;
}

/**
 * What every assistant message is about, by id. A text without a marker takes, in this order: the message its `[re:…]` names; the one
 * request the calls of the same answer name, unless what just ended was about another; the helper, command or message of his it is
 * the first text after; the text before it in the same turn. A message of his and a text before it count only while no other request
 * is in play. What is left answers the message the host recorded for it. `items`: the earlier messages, then the live ones.
 */
export function topicsOf(items: readonly TopicItem[], topics: readonly Topic[] | undefined, { tools = {}, voices, fates = [], running = false }: TopicFacts = {}): Map<string, About> {
  const out = new Map<string, About>();
  if (!topics?.length) return out;
  const pieces = piecesOf(items, tools);
  const lastText = pieces.findLastIndex((p) => p.kind === "text");
  const textsIn = new Map<string, number>();
  for (const p of pieces) if (p.kind === "text") textsIn.set(p.msg, (textsIn.get(p.msg) ?? 0) + 1);

  const requestsOf = (tasks: readonly number[]): Named => new Map(tasks.map((n) => { const t = topicOfStep(topics, String(n)); return [t?.id ?? -n, t] as const; }));
  const callNames = (p: Extract<Piece, { kind: "call" }>): Named => {
    const run = p.tasks.length ? undefined : topicOfRun(topics, p.id);
    return run ? new Map([[run.id, run]]) : requestsOf(p.tasks);
  };

  const his = new Map(pieces.flatMap((p) => (p.kind === "his" ? [[p.uuid, p.text] as const] : [])));
  const filedUnder = Map.groupBy(fates, (f) => f.uuid);
  /** What a message of his is about: a request it replied about or was filed under, else the message itself. */
  const ofHis = (uuid: string, first: "replied" | "filed"): TextTopic => {
    const text = his.get(uuid) ?? "";
    const reply = repliedTopic(topics, text);
    const filed = requestsOf((filedUnder.get(uuid) ?? []).flatMap((f) => f.task ?? []));
    const known = [...filed.values()].some(Boolean);
    if (reply && (first === "replied" || !known)) return { kind: "request", topic: reply };
    return known ? only(filed) : { kind: "message", uuid, start: startOf(text) };
  };
  const ofRef = (ref: string): TextTopic => {
    const hits = [...new Set([...his.keys(), ...filedUnder.keys()])].filter((uuid) => uuid.toLowerCase().startsWith(ref.toLowerCase()));
    return hits.length === 1 ? ofHis(hits[0]!, "filed") : NONE;
  };

  /** How many texts came before the one being read, and after how many each request was named last. */
  let count = 0;
  // What was named before the first message the page holds is not known: each request that was open then counts as named there.
  const play = new Map<number, number>(openAt(topics, items).map((t) => [t.id, 0]));
  const othersInPlay = (but?: Topic) => [...play].some(([id, at]) => id !== but?.id && count - at <= IN_PLAY_TEXTS);
  let turn = newTurn();
  const name = (named: Named, into: Named = turn.named) => { for (const [id, t] of named) { play.set(id, count); into.set(id, t); } };
  const nameTopic = (t: TextTopic, into?: Named) => { if (t.kind === "request") name(new Map([[t.topic.id, t.topic]]), into); };

  /** What ended or was said since the last text. `mid`: while the turn was at work, so the next text need not be about it. */
  let opened: { topic: TextTopic; his: boolean; mid: boolean }[] = [];
  let before = NONE;
  /** The answer the newest text stands in. */
  let saidIn: string | undefined;
  const started = new Map<string, Named>();
  /** The turn's newest piece is a call, so what comes now came while it worked. */
  let atWork = false;
  /** Nothing was said or called yet since the turn began. */
  let fresh = false;

  const ofEnded = (p: Extract<Piece, { kind: "ended" }>): TextTopic => {
    const named = started.get(p.call ?? "");
    if (named?.size) return only(named);
    const run = topicOfRun(topics, p.call, p.run);
    return run ? { kind: "request", topic: run } : only(requestsOf(p.tasks));
  };
  const open = (topic: TextTopic, byHim: boolean) => {
    if (!atWork && !fresh) { turn = newTurn(); before = NONE; }
    if (!atWork) fresh = true;
    opened.push({ topic, his: byHim, mid: atWork });
    nameTopic(topic, byHim ? turn.his : turn.named);
    if (topic.kind === "message") turn.messages.set(topic.uuid, topic);
    if (topic.kind === "none") turn.strange = true;
  };

  const ofOpened = (): TextTopic => {
    const topic = agreed(opened.map((o) => o.topic));
    if (topic.kind === "request") return opened.every((o) => o.his) && othersInPlay(topic.topic) ? NONE : topic;
    return topic.kind === "message" && opened.some((o) => o.mid) && othersInPlay() ? NONE : topic;
  };
  const ofTurn = (after: Named): TextTopic => {
    const sure = new Map([...turn.named, ...after]);
    const all = new Map([...sure, ...turn.his]);
    if (all.size) { const t = only(all); return sure.size || !othersInPlay(t.topic) ? t : NONE; }
    return turn.messages.size && !turn.strange ? agreed([...turn.messages.values()]) : NONE;
  };
  const ofUnmarked = (p: Extract<Piece, { kind: "text" }>, after: Named, report: boolean): TextTopic => {
    // One mark for a message of several texts does not say which of them it stands on.
    if (p.refs.length) return textsIn.get(p.msg) === 1 ? agreed(p.refs.map(ofRef)) : NONE;
    if (report) return ofTurn(after);
    // "That one is back, now the other": a text between two requests is about both.
    if (after.size) return opened.every((o) => o.topic.kind !== "request" || after.has(o.topic.topic.id)) ? only(after) : NONE;
    if (opened.length) return ofOpened();
    return othersInPlay(before.topic) ? NONE : before;
  };

  pieces.forEach((p, i) => {
    if (p.kind === "his") return open(ofHis(p.uuid, "replied"), true);
    if (p.kind === "ended" && p.mid) {
      const topic = ofEnded(p);
      nameTopic(topic);
      if (topic.kind === "none") { turn.strange = true; before = NONE; }
      return;
    }
    if (p.kind === "ended") return open(ofEnded(p), false);
    if (p.kind === "other") return open(NONE, false);
    if (p.kind === "turn") { atWork = false; return; }
    if (p.kind === "stop") { turn = newTurn(); before = NONE; opened = []; atWork = false; return; }
    fresh = false;
    let about = out.get(p.msg);
    if (!about) out.set(p.msg, (about = { texts: [], calls: new Map(), ids: new Set(), key: "" }));
    atWork = p.kind === "call";
    if (p.kind === "call") {
      const named = callNames(p);
      const note = named.size || (p.answer !== saidIn && othersInPlay(before.topic)) ? undefined : before.topic;
      name(named);
      const shown = [...named.values()].filter((t) => t !== undefined);
      about.calls.set(p.id, { named: shown, ...(note ? { note } : {}) });
      started.set(p.id, named);
      for (const t of note ? [note] : shown) about.ids.add(t.id);
      return;
    }
    if (p.kind === "mark") {
      const named = requestsOf([p.task]);
      name(named);
      before = only(named);
      opened = [];
      return;
    }
    saidIn = p.answer;
    let parts: TopicPart[];
    if (p.marks.length) {
      parts = sectionsOf(p.text, p.marks).map((s): TopicPart => {
        const named = requestsOf(s.id === undefined ? [] : [s.id]);
        name(named);
        const topic = only(named);
        return { ...topic, text: topic.topic ? withoutName(s.text, topic.topic.name) : s.text };
      });
      before = only(requestsOf([p.marks.at(-1)!.id]));
    } else {
      const after: Named = new Map();
      let j = i + 1;
      // A call of a later answer came after more thought, and need not be what this text announced.
      for (let next = pieces[j]; next?.kind === "call" && next.answer === p.answer; next = pieces[++j]) for (const [id, t] of callNames(next)) after.set(id, t);
      const topic = ofUnmarked(p, after, voices?.get(p.msg)?.[about.texts.length] === "report");
      if (p.refs.length) nameTopic(topic);
      const waits = running && i === lastText && i === pieces.length - 1 && !p.refs.length;
      parts = sectionsOf(p.text, []).map((s): TopicPart => ({ ...(waits ? { kind: "none", pending: true } : topic), text: s.text }));
      before = topic;
    }
    for (const { topic } of parts) if (topic) about.ids.add(topic.id);
    // Not named, but said in answer to his reply about a request: it has to do with that one.
    if (parts.some((t) => t.kind === "none")) for (const t of turn.his.values()) if (t) about.ids.add(t.id);
    about.texts.push(parts);
    opened = [];
    count++;
  });
  // What no fact names still answers a message of his when the host recorded it: that is said, and not that nothing is known.
  for (const { id, answers: [uuid] = [] } of items) {
    const about = uuid && out.get(id);
    if (about) about.texts = about.texts.map((parts) => parts.map((p): TopicPart => (p.kind === "none" && !p.pending ? { kind: "message", uuid, start: startOf(his.get(uuid) ?? ""), text: p.text } : p)));
  }
  for (const about of out.values()) {
    about.key = JSON.stringify([[...about.ids], about.texts.map((parts) => parts.map((s) => [s.kind, s.kind === "message" ? [s.uuid, s.start] : s.kind === "request" ? shownOf(s.topic) : s.pending]))]);
  }
  return out;
}

/** All of a request that a row draws. */
const shownOf = (t: Topic) => [t.id, t.name, t.title, t.hue];

/** The requests some calls are about, in their order: those they name, else the one of the text that announced them. */
export type CallTopics = (ids: readonly string[]) => readonly Topic[];

export function callTopics(about: ReadonlyMap<string, About>): CallTopics {
  const calls = new Map([...about.values()].flatMap((a) => [...a.calls]));
  return (ids) => {
    const mine = ids.flatMap((id) => calls.get(id) ?? []);
    const named = mine.flatMap((c) => c.named);
    return [...new Map((named.length ? named : mine.flatMap((c) => c.note ?? []).slice(0, 1)).map((t) => [t.id, t] as const)).values()];
  };
}

/** The one request a card's call is about; none when it names several. */
export function onlyTopic(of: CallTopics | undefined, id: string): Topic | undefined {
  const all = of?.([id]) ?? [];
  return all.length === 1 ? all[0] : undefined;
}

/** What a row draws of its calls'requests, as one string to compare. */
export const callsKey = (of: CallTopics, ids: readonly string[]): string => JSON.stringify([of(ids), ...ids.map((id) => of([id]))].map((list) => list.map(shownOf)));
