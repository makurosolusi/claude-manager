import { replySegments } from "./workspace.model.ts";

/** What `toolRuns` reads of a chat message (live) or a transcript item (reloaded); both fit as they are. */
export interface RunItem {
  id: string;
  role: string;
  text: string;
  error?: string;
  /** Live messages: their tool call ids, and where each came in the text (see `replySegments`). */
  toolIds?: readonly string[];
  toolAt?: Record<string, number>;
  /** Reloaded transcript items: their tool steps (shown after the text) and hand-offs. */
  steps?: readonly { id: string }[];
  agents?: readonly unknown[];
}

export interface RunOptions {
  /** Ids of the messages that end their reply; they carry the footer and never fold. */
  lastOfReply?: ReadonlySet<string>;
  /** Ids with a captured thought row; they never fold (the row would vanish). */
  thoughts?: Readonly<Record<string, unknown>>;
}

/** Tool call ids of an item, in order. */
const idsOf = (m: RunItem): readonly string[] => m.toolIds ?? m.steps?.map((s) => s.id) ?? [];

/** True when the last thing the item shows is its tool calls (no text after them). */
const endsInTools = (m: RunItem): boolean => (m.toolIds ? replySegments({ text: m.text, toolIds: [...m.toolIds], toolAt: m.toolAt }).at(-1)?.kind === "tools" : idsOf(m).length > 0);

/**
 * Tool-only messages folded into the one before them. The API sends one assistant message per tool call, so five calls in a row
 * were five rows with a gap each. A message with no text, error or thought, that does not end its reply, joins the previous
 * assistant message when that one ends in tool calls: `extra` has the ids to append to the lead's last tool group, `folded`
 * the messages not to render on their own. Transcript items fold the same way when neither side delegated to a worker. Pure.
 */
export function toolRuns(items: readonly RunItem[], opts: RunOptions = {}): { extra: Map<string, string[]>; folded: Set<string> } {
  const extra = new Map<string, string[]>();
  const folded = new Set<string>();
  let lead: RunItem | null = null;
  for (const m of items) {
    if (m.role !== "assistant") { lead = null; continue; }
    const plain = !m.agents?.length && !lead?.agents?.length;
    const alone = m.text.trim() === "" && !m.error && !opts.thoughts?.[m.id] && !opts.lastOfReply?.has(m.id) && idsOf(m).length > 0;
    if (lead && alone && plain && endsInTools(lead)) {
      folded.add(m.id);
      extra.set(lead.id, [...(extra.get(lead.id) ?? []), ...idsOf(m)]);
      continue;
    }
    lead = m;
  }
  return { extra, folded };
}
