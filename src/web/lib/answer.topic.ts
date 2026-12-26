import type { Topic } from "../../board/board.types.ts";
import type { TopicMark } from "../../managers/topic.mark.ts";
import { splitReply } from "../../tasks/reply.line.ts";
import { explicitRef } from "../../tasks/tasks.link.ts";
import { parentOf } from "../../tasks/tasks.mirror.ts";
import { topicOfStep } from "@/components/topic.tag.tsx";
import { isStopMark } from "./answer.facts.ts";
import type { Voice } from "./answer.voice.ts";
import { replySegments } from "./workspace.model.ts";

// Which of the owner's requests each text of an answer is about (docs/plans/task-markers.md, job D). Pure.

/** A piece of one text about one request (`topic` absent: none known); `named`: the request changes here, so its name shows. */
export interface TopicPart { topic?: Topic; text: string; named: boolean }

/** What one message is about: the pieces of each of its texts, in their order, and every request it has something to do with. */
export interface About { texts: TopicPart[][]; ids: Set<number>; key: string }

/** The tasks an answer's own words are about; what its calls did is not counted. */
export const tasksSaid = (about: About | undefined): Topic[] => [...new Map(about?.texts.flat().flatMap((p) => (p.topic ? [[p.topic.id, p.topic] as const] : []))).values()];

/** The task a sent message of his replies about, when the page knows it. */
export function repliedTopic(topics: readonly Topic[] | undefined, text: string): Topic | undefined {
  const task = splitReply(text).reply?.task;
  return task ? topicOfStep(topics, String(task)) : undefined;
}

interface Called { input?: unknown; task?: number }

/** What is read of a live message (`toolIds`) or a transcript item (`steps`, `agents`); both fit as they are. */
export interface TopicItem {
  id: string;
  role: string;
  text: string;
  marks?: readonly TopicMark[];
  toolIds?: string[];
  toolAt?: Record<string, number>;
  steps?: readonly (Called & { id: string })[];
  agents?: readonly (Called & { id: string })[];
}

/** `text` cut where each marked task's part begins; what stands before the first mark has no `id`. Empty parts are left out. */
export function sectionsOf(text: string, marks: readonly TopicMark[]): { id?: number; text: string }[] {
  const cuts: { at: number; id?: number }[] = [{ at: 0 }, ...marks];
  return cuts.flatMap((c, i) => {
    const part = text.slice(c.at, cuts[i + 1]?.at).trim();
    return part ? [{ ...(c.id === undefined ? {} : { id: c.id }), text: part }] : [];
  });
}

/** A text that asks him something: a line that ends with a question mark. */
export const asks = (text: string): boolean => /\?[\s"')\]*_]*$/m.test(text);

/** The task a call names: the transcript read it already, a live call says it in its brief (as transcript.read.ts `taskOf`). */
function taskNamed(call: Called): number | undefined {
  if (call.task !== undefined) return call.task;
  const i = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
  const said = [i.description, i.prompt, i.message].filter((v) => typeof v === "string").join("\n");
  for (const ref of [explicitRef(said), parentOf(said)]) if (ref && "id" in ref) return ref.id;
  return Number.isInteger(i.into) ? (i.into as number) : undefined;
}

type Piece =
  | { kind: "text"; msg: string; text: string; marks: TopicMark[] }
  | { kind: "call"; msg: string; task?: number }
  /** A marker with no text after it: what follows is about that task. */
  | { kind: "mark"; msg: string; task: number }
  /** A message of his; `about`: the task it replies about, so what answers it is about that task until something says another. */
  | { kind: "end"; about?: Topic };

function piecesOf(m: TopicItem, tools: Record<string, Called>): Piece[] {
  const out: Piece[] = [];
  let marks = [...(m.marks ?? [])];
  let from = 0;
  const say = (text: string) => {
    const start = m.text.indexOf(text, from);
    from = start + text.length;
    const own = marks.filter((x) => x.at < from).map((x) => ({ ...x, at: Math.max(x.at - start, 0) }));
    marks = marks.slice(own.length);
    out.push({ kind: "text", msg: m.id, text, marks: own });
  };
  const call = (c: Called | undefined) => out.push({ kind: "call", msg: m.id, task: c && taskNamed(c) });
  if (m.toolIds) {
    for (const s of replySegments({ text: m.text, toolIds: m.toolIds, toolAt: m.toolAt })) {
      if (s.kind === "text") say(s.text);
      else for (const id of s.ids) call(tools[id]);
    }
  } else {
    if (m.text.trim()) say(m.text.trim());
    for (const c of [...(m.steps ?? []), ...(m.agents ?? [])]) call(c);
  }
  if (marks.length) out.push({ kind: "mark", msg: m.id, task: marks.at(-1)!.id });
  return out;
}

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

/**
 * What every assistant message is about, by id. A text's request: its marker, else the one request the calls right after it name, else
 * the previous text's of the same turn, else the one he replied about, else none. A report takes only its markers, else the one he
 * replied about. `items`: the earlier messages, then the live ones.
 */
export function topicsOf(
  items: readonly TopicItem[], topics: readonly Topic[] | undefined,
  { tools = {}, voices }: { tools?: Record<string, Called>; voices?: ReadonlyMap<string, readonly Voice[]> } = {},
): Map<string, About> {
  const out = new Map<string, About>();
  if (!topics?.length) return out;
  const topicOf = (task: number | undefined) => (task === undefined ? undefined : topicOfStep(topics, String(task)));
  const pieces = items.flatMap((m): Piece[] => (m.role === "user" || isStopMark(m.text) ? [{ kind: "end", about: repliedTopic(topics, m.text) }] : m.role === "assistant" ? piecesOf(m, tools) : []));
  let current: Topic | undefined;
  let replied: Topic | undefined;
  let shown: number | undefined;
  pieces.forEach((p, i) => {
    if (p.kind === "end") {
      current = replied = p.about;
      shown = undefined;
      return;
    }
    let about = out.get(p.msg);
    if (!about) out.set(p.msg, (about = { texts: [], ids: new Set(), key: "" }));
    if (p.kind === "mark") current = topicOf(p.task);
    else if (p.kind === "call") {
      const t = topicOf(p.task) ?? current;
      if (t) about.ids.add(t.id);
    } else {
      const after = new Set<Topic>();
      for (let j = i + 1; pieces[j] && pieces[j]!.kind !== "end" && pieces[j]!.kind !== "text"; j++) {
        const next = pieces[j]!;
        const t = next.kind === "call" ? topicOf(next.task) : undefined;
        if (t) after.add(t);
      }
      const unmarked = voices?.get(p.msg)?.[about.texts.length] === "report" ? replied : after.size === 1 ? [...after][0] : current;
      const parts = sectionsOf(p.text, p.marks).map((s): TopicPart => {
        const topic = p.marks.length ? topicOf(s.id) : unmarked;
        const named = !!topic && topic.id !== shown;
        shown = topic?.id;
        if (topic) about.ids.add(topic.id);
        return { ...(topic ? { topic } : {}), text: topic && p.marks.length ? withoutName(s.text, topic.name) : s.text, named };
      });
      about.texts.push(parts);
      current = p.marks.length ? topicOf(p.marks.at(-1)!.id) : unmarked;
    }
  });
  for (const about of out.values()) {
    about.key = JSON.stringify([[...about.ids], about.texts.map((parts) => parts.map((s) => [s.topic?.id, s.topic?.name, s.topic?.hue, s.named]))]);
  }
  return out;
}
