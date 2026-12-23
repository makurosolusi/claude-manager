import type { Database } from "bun:sqlite";
import { HOST_NOTE_SQL } from "../control/message.mark.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { isGenericTitle } from "../control/chat.title.fallback.ts";
import { dropPromptTitle, mergeTitle, resolveChatTitle, saysNothing, TITLE_RANK, type SavedTitle, type TitleFacts } from "./chat.title.ts";
import { promptLine } from "./session.title.ts";

// The analytics-DB side of chat titles: what the host can't know (Claude's title, the first prompt), read for every listed
// chat at once, and the better titles it gives saved back on the host record.

/** Owner prompts read per session to find the first that says something (a hand-over brief has no topic; "baru" and "lanjut" say nothing). */
const PROMPT_SCAN = 8;
/** Leading whitespace a command, caveat or system line may start with (`LTRIM` trims spaces only by default). */
const BLANKS = "' ' || char(9) || char(10) || char(13)";

const marksOf = (ids: readonly string[]) => ids.map(() => "?").join(", ");

/**
 * Stored session names of `ids` and first real owner prompts of `promptIds`, in two queries (none for an empty list).
 * Command, caveat and system lines (a text that starts with a `<tag`), host notes and prompt text not stored are never a prompt.
 */
export function titleFacts(db: Database, ids: readonly string[], promptIds: readonly string[] = ids): Map<string, TitleFacts> {
  const out = new Map<string, TitleFacts>();
  if (ids.length) {
    for (const r of db.query<{ id: string; title: string | null }, string[]>(`SELECT id, title FROM sessions WHERE id IN (${marksOf(ids)})`).all(...ids)) out.set(r.id, { sessionTitle: r.title });
  }
  if (!promptIds.length) return out;
  const prompts = db.query<{ id: string; text: string }, string[]>(
    `SELECT id, text FROM (
       SELECT p.session_id AS id, p.text, ROW_NUMBER() OVER (PARTITION BY p.session_id ORDER BY p.ts) AS n FROM prompts p
       WHERE p.session_id IN (${marksOf(promptIds)}) AND p.agent_id IS NULL AND p.text IS NOT NULL AND LTRIM(p.text, ${BLANKS}) NOT LIKE '<%' AND NOT ${HOST_NOTE_SQL}
     ) WHERE n <= ${PROMPT_SCAN} ORDER BY id, n`,
  ).all(...promptIds);
  for (const r of prompts) {
    const f = out.get(r.id) ?? {};
    const line = promptLine(r.text);
    if (line && (!f.firstPrompt || (isGenericTitle(promptLine(f.firstPrompt)) && !isGenericTitle(line)))) f.firstPrompt = r.text;
    out.set(r.id, f);
  }
  return out;
}

const sessionsOf = (m: ManagerRecord) => (m.sessionId ? [m.id, m.sessionId] : [m.id]);
/** A chat a prompt could still give a better title: untitled, only "<folder> · <day>" so far, or a title that says nothing. */
const wantsPrompt = (m: ManagerRecord) => saysNothing(m) || (m.titleRank ?? TITLE_RANK.fallback) === TITLE_RANK.fallback;

/** Titles for chats with no manager: a stored one that says nothing gives way to the first message that does. Names nothing it cannot better. */
export function sayingTitles(db: Database, rows: readonly { id: string; title: string }[]): Map<string, string> {
  const vague = rows.filter((r) => isGenericTitle(r.title)).map((r) => r.id);
  return new Map([...titleFacts(db, [], vague)].flatMap(([id, f]) => {
    const line = promptLine(f.firstPrompt ?? null, true);
    return isGenericTitle(line) ? [] : [[id, line] as const];
  }));
}

/**
 * The records with their titles resolved from the DB (the chat's first session, then its live one after a /clear), never
 * a worse title than the one they have; each better one is saved on the host with `save`. Prompts are read only for chats
 * that still want one, and only when `keepPrompts` ("Keep prompt text") is on; when it is off a saved prompt title is
 * replaced by the next source, as the setting also hides prompt text stored before. Failed saves are logged once per call
 * (an old host without the `title` verb fails them all) and the list still shows the titles.
 */
export async function withTitles<M extends ManagerRecord>(db: Database, managers: readonly M[], save: (managerId: string, t: SavedTitle) => Promise<unknown>, keepPrompts: boolean): Promise<M[]> {
  const unique = (list: M[]) => [...new Set(list.flatMap(sessionsOf))];
  const facts = titleFacts(db, unique([...managers]), keepPrompts ? unique(managers.filter(wantsPrompt)) : []);
  const failed: { id: string; err: unknown }[] = [];
  const saves: Promise<unknown>[] = [];
  const rows = managers.map((m) => {
    const first = facts.get(m.id) ?? {};
    const live = (m.sessionId && facts.get(m.sessionId)) || {};
    const next = resolveChatTitle(m, { sessionTitle: first.sessionTitle || live.sessionTitle, firstPrompt: keepPrompts ? first.firstPrompt || live.firstPrompt : null });
    const row = { ...m };
    const drop = !keepPrompts && m.titleRank === TITLE_RANK.prompt;
    if ((drop ? dropPromptTitle(row, next) : mergeTitle(row, next)) && next.rank !== TITLE_RANK.rename) {
      saves.push(save(m.id, { title: next.title, rank: next.rank, ...(drop ? { dropPrompt: true as const } : {}) }).catch((err: unknown) => void failed.push({ id: m.id, err })));
    }
    return row;
  });
  await Promise.all(saves);
  if (failed.length) {
    const { id, err } = failed[0]!;
    console.warn(`chat titles not saved for ${failed.length} chat(s), first manager ${id}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return rows;
}
