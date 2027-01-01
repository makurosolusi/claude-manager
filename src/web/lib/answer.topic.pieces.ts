import { tasksNamed } from "../../managers/call.tasks.ts";
import type { TopicMark } from "../../managers/topic.mark.ts";
import { isHostNote } from "@/components/manager.session.model.tsx";
import { isStopMark } from "./answer.facts.ts";
import { isInjected } from "./workspace.notify.ts";
import { replySegments } from "./workspace.model.ts";

// A chat as one row of texts, calls and what came in between, for answer.topic.ts to read its facts from. Pure.

export interface Called { id?: string; name?: string; input?: unknown; task?: number; tasks?: number[] }

/** What is read of a live message (`toolIds`) or a transcript item (`steps`, `agents`); both fit as they are. */
export interface TopicItem {
  id: string;
  /** The answer a stored line is a part of; a live message is the whole answer. */
  mid?: string;
  role: string;
  text: string;
  /** When it came: a live message's (ms), a stored one's. */
  at?: number;
  ts?: string | null;
  /** His row, whatever it looks like. */
  own?: true;
  marks?: readonly TopicMark[];
  /** Which messages of his the host recorded that it answers (turn.links.ts). */
  answers?: readonly string[];
  /** What its `[re:…]` marks name: the first six hex digits of a message's uuid. */
  refs?: readonly string[];
  toolIds?: string[];
  toolAt?: Record<string, number>;
  steps?: readonly (Called & { id: string })[];
  agents?: readonly (Called & { id: string })[];
  /** A live message: what ended before it, and that it begins a turn no message of his began (managers.turn.ts). */
  woke?: readonly { run: string; call?: string; mid?: true }[];
  opens?: true;
}

export type Piece =
  | { kind: "text"; msg: string; answer: string; text: string; marks: TopicMark[]; refs: readonly string[] }
  /** `tasks`: the numbers the call itself says. */
  | { kind: "call"; msg: string; answer: string; id: string; tasks: readonly number[] }
  /** A marker with no text after it: what follows is about that task. */
  | { kind: "mark"; msg: string; task: number }
  /** A message of his. */
  | { kind: "his"; uuid: string; text: string }
  /** A helper or a command ended: the call that started it, and the tasks its summary names. `mid`: while a turn was at work, and nothing says which text knows of it. */
  | { kind: "ended"; call?: string; run?: string; tasks: readonly number[]; mid?: true }
  /** Another message a machine wrote: what it is about is not known. */
  | { kind: "other" }
  /** The turn before is over; what follows belongs to a new one. */
  | { kind: "turn" }
  | { kind: "stop" };

/** The task numbers a call names: the transcript read them already, a live call says them itself. */
const tasksOf = (c: Called | undefined): readonly number[] => c?.tasks ?? (c?.task !== undefined ? [c.task] : tasksNamed(c?.name ?? "", c?.input));

function answerPieces(m: TopicItem, tools: Record<string, Called>): Piece[] {
  const out: Piece[] = [];
  const answer = m.mid ?? m.id;
  let marks = [...(m.marks ?? [])];
  let from = 0;
  const say = (text: string) => {
    const start = m.text.indexOf(text, from);
    from = start + text.length;
    const own = marks.filter((x) => x.at < from).map((x) => ({ ...x, at: Math.max(x.at - start, 0) }));
    marks = marks.slice(own.length);
    out.push({ kind: "text", msg: m.id, answer, text, marks: own, refs: m.refs ?? [] });
  };
  const call = (id: string, c: Called | undefined) => out.push({ kind: "call", msg: m.id, answer, id, tasks: tasksOf(c) });
  if (m.toolIds) {
    for (const s of replySegments({ text: m.text, toolIds: m.toolIds, toolAt: m.toolAt })) {
      if (s.kind === "text") say(s.text);
      else for (const id of s.ids) call(id, tools[id]);
    }
  } else {
    if (m.text.trim()) say(m.text.trim());
    for (const c of [...(m.steps ?? []), ...(m.agents ?? [])]) call(c.id, c);
  }
  if (marks.length) out.push({ kind: "mark", msg: m.id, task: marks.at(-1)!.id });
  return out;
}

/** The id of a part `turnMessages` split off his message. */
const HOST_LINE = /:(?:note|auto\d+)$/;
const NOTE = /<task-notification>[\s\S]*?(?:<\/task-notification>|(?=<task-notification>)|$)/g;
const inTag = (text: string, name: string): string | undefined => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() || undefined;

function userPieces(m: TopicItem): Piece[] {
  if (!m.own && (isInjected(m.text) || isHostNote({ text: m.text }))) {
    // A line the host put ahead of his message says nothing of its own.
    if (HOST_LINE.test(m.id)) return [];
    const ended = (m.text.match(NOTE) ?? []).map((note): Piece => {
      const says = inTag(note, "summary") ?? "";
      return { kind: "ended", call: inTag(note, "tool-use-id"), run: inTag(note, "task-id"), tasks: [...new Set([...says.matchAll(/\bT-(\d{1,7})\b/g)].map((x) => Number(x[1])))] };
    });
    return ended.length ? ended : [{ kind: "other" }];
  }
  return [{ kind: "his", uuid: m.id, text: m.text }];
}

/** What came before a live message and has no row of its own. What ended while the turn before was at work and was not seen by it began this one. */
function openingPieces({ woke = [], opens }: TopicItem): Piece[] {
  const ended = woke.map(({ mid, ...e }): Piece => ({ kind: "ended", ...e, tasks: [], ...(mid && !opens ? { mid } : {}) }));
  if (opens && !ended.length) ended.push({ kind: "other" });
  return opens || woke.some((e) => !e.mid) ? [{ kind: "turn" }, ...ended] : ended;
}

export const piecesOf = (items: readonly TopicItem[], tools: Record<string, Called>): Piece[] =>
  items.flatMap((m): Piece[] => [...openingPieces(m), ...(isStopMark(m.text) ? [{ kind: "stop" } as const] : m.role === "user" ? userPieces(m) : m.role === "assistant" ? answerPieces(m, tools) : [])]);
