import { isStopMark } from "./answer.facts.ts";
import { replySegments } from "./workspace.model.ts";

// Which of an answer's texts is a note between work steps, and which is the report that closes a turn. Pure.

/**
 * How one text reads: a working note (`lead`: the first of its turn, which carries the label), the report of a turn that did work, or
 * plain: a turn without calls, or a closing text not decided yet (the turn runs, or it was cut short).
 */
export type Voice = "lead" | "note" | "report" | "plain";

/** What is read of a live message (`toolIds`) or a transcript item (`tools`, `steps`, `agents`); both fit as they are. */
export interface Spoken {
  id: string;
  role: string;
  text: string;
  error?: string;
  toolIds?: string[];
  toolAt?: Record<string, number>;
  tools?: readonly string[];
  steps?: readonly unknown[];
  agents?: readonly unknown[];
}

/** What is read of the end of a live turn. */
export interface TurnEnd { afterId: string | null; isError?: boolean; cutBy?: string }

/** A text of the turn being read, or (null) a call. */
type Said = { id: string; at: number } | null;

/** The pieces of one assistant message, as they are drawn; a transcript item's calls come after its text. */
function saidOf(m: Spoken): Said[] {
  if (!m.toolIds) {
    const called = !!(m.tools?.length || m.steps?.length || m.agents?.length);
    return [...(m.text.trim() ? [{ id: m.id, at: 0 }] : []), ...(called ? [null] : [])];
  }
  let at = 0;
  return replySegments({ text: m.text, toolIds: m.toolIds, toolAt: m.toolAt }).map((s) => (s.kind === "text" ? { id: m.id, at: at++ } : null));
}

/**
 * The voice of every assistant text, by message id, in the order of its texts. `items`: the transcript's earlier messages, then the live
 * ones. A turn ends at a user message, at a stop mark, or at a footer; the last one is still open while `running`. Every end only adds
 * to the list, so a report never becomes a note.
 */
export function voicesOf(items: readonly Spoken[], footers: readonly TurnEnd[], running: boolean): Map<string, Voice[]> {
  const out = new Map<string, Voice[]>();
  const ends = new Map(footers.map((f) => [f.afterId, f]));
  let turn: Said[] = [];
  let cut = false;
  const close = (open: boolean) => {
    const lastCall = turn.lastIndexOf(null);
    const lead = turn.findIndex((s) => s !== null);
    turn.forEach((s, i) => {
      if (!s) return;
      const closing = i === turn.length - 1 && !open && !cut;
      const voice: Voice = lastCall < 0 ? "plain" : i < lastCall ? (i === lead ? "lead" : "note") : closing ? "report" : "plain";
      const of = out.get(s.id) ?? [];
      of[s.at] = voice;
      out.set(s.id, of);
    });
    turn = [];
    cut = false;
  };
  for (const m of items) {
    const stopped = m.role !== "assistant" && isStopMark(m.text);
    if (stopped) cut = true;
    if (stopped || m.role === "user") close(false);
    else if (m.role === "assistant") {
      turn.push(...saidOf(m));
      if (m.error) cut = true;
    }
    const end = ends.get(m.id);
    if (end) {
      if (end.isError || end.cutBy) cut = true;
      close(false);
    }
  }
  close(running);
  return out;
}
