import type { UiMessage } from "../../managers/transcript.read.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { ChatMessage, ToolCall } from "./managers.model.ts";
import { replySegments } from "./workspace.model.ts";
import { delegationOf } from "./workspace.team.ts";

// The words, steps and hand-offs of one answer message in one shape, whether it came live from the host or from the transcript.

/** A call that handed work to a helper; `worker` once the host lists it. */
export interface Handoff { call: ToolCall; worker?: WorkerView }

/** One piece of an answer, in the order it came. */
export type AnswerPart =
  | { kind: "text"; text: string }
  | { kind: "calls"; steps: ToolCall[]; handoffs: Handoff[] }
  /** Steps the transcript only counts. */
  | { kind: "count"; tools: number };

type Said = Pick<ChatMessage, "text" | "toolIds" | "toolAt">;

/** The pieces of message `m`; `extra`: the calls of the messages folded into it, which join its last calls. A call `callOf` does not know is left out. */
export function answerParts(m: Said, extra: readonly string[] | undefined, callOf: (id: string) => Handoff | undefined): AnswerPart[] {
  return replySegments(m).map((s, i, all): AnswerPart => {
    if (s.kind === "text") return s;
    const calls = [...s.ids, ...(i === all.length - 1 ? extra ?? [] : [])].flatMap((id) => callOf(id) ?? []);
    return { kind: "calls", steps: calls.flatMap((c) => (delegationOf(c.call) ? [] : [c.call])), handoffs: calls.filter((c) => delegationOf(c.call)) };
  });
}

/** The same for a transcript item: its calls come after its text, and those without a stored step are only counted. */
export function earlierParts(m: UiMessage, extra: readonly string[] | undefined, callOf: (id: string) => Handoff | undefined): AnswerPart[] {
  const toolIds = [...(m.steps ?? []), ...(m.agents ?? [])].map((c) => c.id);
  const parts = answerParts({ text: m.text, toolIds, toolAt: Object.fromEntries(toolIds.map((id) => [id, m.text.length])) }, extra, callOf);
  const counted = m.steps?.length ? 0 : m.tools.length - (m.agents?.length ?? 0);
  return counted > 0 ? [...parts.filter((p) => p.kind === "text"), { kind: "count", tools: counted }, ...parts.filter((p) => p.kind === "calls")] : parts;
}
