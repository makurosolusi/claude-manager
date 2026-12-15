import type { Database } from "bun:sqlite";
import { HOST_NOTE_SQL } from "../control/message.mark.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { mergeTitle, resolveChatTitle, TITLE_RANK, type SavedTitle, type TitleFacts } from "./chat.title.ts";
import { promptLine } from "./session.title.ts";

// The analytics-DB side of chat titles: what the host can't know (Claude's title, the first prompt), read for every listed
// chat at once, and the better titles it gives saved back on the host record.

/** Owner prompts read per session to find the first real one (a hand-over brief has no topic and is skipped). */
const PROMPT_SCAN = 5;
/** Leading whitespace a command, caveat or system line may start with (`LTRIM` trims spaces only by default). */
const BLANKS = "' ' || char(9) || char(10) || char(13)";

/**
 * Stored session names and first real owner prompts of `ids`, in two queries. Command, caveat and system lines (a text
 * that starts with a `<tag`), host notes and prompt text not stored (privacy) are never a prompt.
 */
export function titleFacts(db: Database, ids: readonly string[]): Map<string, TitleFacts> {
  const out = new Map<string, TitleFacts>();
  if (!ids.length) return out;
  const marks = ids.map(() => "?").join(", ");
  for (const r of db.query<{ id: string; title: string | null }, string[]>(`SELECT id, title FROM sessions WHERE id IN (${marks})`).all(...ids)) out.set(r.id, { sessionTitle: r.title });
  const prompts = db.query<{ id: string; text: string }, string[]>(
    `SELECT id, text FROM (
       SELECT p.session_id AS id, p.text, ROW_NUMBER() OVER (PARTITION BY p.session_id ORDER BY p.ts) AS n FROM prompts p
       WHERE p.session_id IN (${marks}) AND p.agent_id IS NULL AND p.text IS NOT NULL AND LTRIM(p.text, ${BLANKS}) NOT LIKE '<%' AND NOT ${HOST_NOTE_SQL}
     ) WHERE n <= ${PROMPT_SCAN} ORDER BY id, n`,
  ).all(...ids);
  for (const r of prompts) {
    const f = out.get(r.id) ?? {};
    if (!f.firstPrompt && promptLine(r.text)) f.firstPrompt = r.text;
    out.set(r.id, f);
  }
  return out;
}

/**
 * The records with their titles resolved from the DB (the chat's first session, then its live one after a /clear), never
 * a worse title than the one they have; each better one is saved on the host with `save`. A failed save is logged and
 * the list still shows the title.
 */
export async function withTitles<M extends ManagerRecord>(db: Database, managers: readonly M[], save: (managerId: string, t: SavedTitle) => Promise<unknown>): Promise<M[]> {
  const facts = titleFacts(db, [...new Set(managers.flatMap((m) => (m.sessionId ? [m.id, m.sessionId] : [m.id])))]);
  const saves: Promise<unknown>[] = [];
  const rows = managers.map((m) => {
    const first = facts.get(m.id) ?? {};
    const live = (m.sessionId && facts.get(m.sessionId)) || {};
    const next = resolveChatTitle(m, { sessionTitle: first.sessionTitle || live.sessionTitle, firstPrompt: first.firstPrompt || live.firstPrompt });
    const row = { ...m };
    if (mergeTitle(row, next) && next.rank !== TITLE_RANK.rename) {
      saves.push(save(m.id, { title: next.title, rank: next.rank }).catch((err: unknown) => console.warn(`chat title of manager ${m.id} not saved: ${err instanceof Error ? err.message : String(err)}`)));
    }
    return row;
  });
  await Promise.all(saves);
  return rows;
}
