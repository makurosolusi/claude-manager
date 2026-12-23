import { CliError } from "../cli.error.ts";
import { fallbackTitle, isGenericTitle } from "../control/chat.title.fallback.ts";
import { titleText } from "../control/message.mark.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { recordSessionName } from "../host/session.name.ts";
import { promptLine } from "./session.title.ts";

// One chat title for every view (Workspace sidebar, chat header, tasks view): resolved here in a fixed priority and kept
// on the record as `title` + `titleRank`, so the list and the opened chat always agree. A known title is never replaced by
// an empty or lower-priority one; only the owner clearing their own name gives the title back to the next source.

/** Priority of each title source; a lower number wins. */
export const TITLE_RANK = { rename: 1, sessionName: 2, prompt: 3, fallback: 4 } as const;
export type TitleRank = (typeof TITLE_RANK)[keyof typeof TITLE_RANK];
/** A resolved title and the rank of its source. */
export interface ChatTitle { title: string; rank: TitleRank }
/**
 * A title the dashboard may save on the host: any source but the owner's rename (only the `rename` verb sets that).
 * `dropPrompt`: "Keep prompt text" is off, so a saved prompt title must go even for a lower-ranked one (never with rank 3).
 */
export type SavedTitle = ChatTitle & { rank: Exclude<TitleRank, typeof TITLE_RANK.rename>; dropPrompt?: true };
/** What only the analytics DB knows of a chat's session: its stored name (Claude's title or the owner's /rename) and its first real owner prompt. */
export interface TitleFacts { sessionTitle?: string | null; firstPrompt?: string | null }
/** Longest title the host's `title` verb accepts. */
export const CHAT_TITLE_MAX = 200;

type Titled = Pick<ManagerRecord, "agent" | "cwd" | "name" | "sessionName" | "createdAt">;

const bare = (s: string | null | undefined) => (s ?? "").replace(/( \(fork\))+$/, "").trim();

/** The topic of the stored session name; "" for the automatic "<role> <project>" one (with or without " (fork)"). */
function sessionTopic(rec: Titled, facts: TitleFacts): string {
  const auto = recordSessionName({ agent: rec.agent, cwd: rec.cwd });
  const own = bare(titleText(facts.sessionTitle ?? ""));
  if (own && own !== auto && own !== bare(rec.sessionName)) return own;
  const generated = bare(rec.sessionName); // "<role> <project>: <topic>" when it was named with a topic
  const cut = generated.indexOf(": ");
  return cut > 0 ? generated.slice(cut + 2).trim() : "";
}

/** A chat's title: the owner's rename, else a stored session name with a real topic, else the first real owner prompt, else "<folder> · <day>". Never empty. */
export function resolveChatTitle(rec: Titled, facts: TitleFacts = {}): ChatTitle {
  const name = titleText(rec.name ?? "").trim();
  if (name) return { title: name, rank: TITLE_RANK.rename };
  const topic = promptLine(sessionTopic(rec, facts));
  const prompt = promptLine(facts.firstPrompt ?? null, true);
  const says = !isGenericTitle(prompt); // "baru" gives way to what he asked for next
  if (topic && !(says && isGenericTitle(topic))) return { title: topic, rank: TITLE_RANK.sessionName };
  if (prompt) return { title: prompt, rank: TITLE_RANK.prompt };
  return { title: fallbackTitle(rec.cwd, rec.createdAt), rank: TITLE_RANK.fallback };
}

/** Replaces a title made from a prompt with `next` (another source) when prompt text may not be kept; true when `rec` changed. */
export function dropPromptTitle(rec: Pick<ManagerRecord, "title" | "titleRank">, next: ChatTitle): boolean {
  if (rec.titleRank !== TITLE_RANK.prompt || next.rank === TITLE_RANK.prompt || !next.title.trim()) return false;
  rec.title = next.title.trim();
  rec.titleRank = next.rank;
  return true;
}

/** A title that says nothing ("baru") and was not given by the owner: any that says something may replace it. */
export const saysNothing = (rec: Pick<ManagerRecord, "title" | "titleRank">): boolean => rec.titleRank !== TITLE_RANK.rename && isGenericTitle(rec.title ?? "");

/** Takes `next` onto `rec` unless it is empty, ranks below the title `rec` has, or says less than it; true when `rec` changed. */
export function mergeTitle(rec: Pick<ManagerRecord, "title" | "titleRank">, next: ChatTitle): boolean {
  const title = next.title.trim();
  if (!title) return false;
  const rank = rec.titleRank ?? TITLE_RANK.fallback;
  const better = saysNothing(rec) && !isGenericTitle(title) && next.rank !== TITLE_RANK.fallback;
  if (rec.title?.trim() && !better && next.rank > rank) return false;
  if (rank < TITLE_RANK.fallback && next.rank !== TITLE_RANK.rename && isGenericTitle(title) && !isGenericTitle(rec.title ?? "")) return false;
  if (rec.title === title && rec.titleRank === next.rank) return false;
  rec.title = title;
  rec.titleRank = next.rank;
  return true;
}

/** Sets (null clears) the owner's name with the title it implies; clearing it hands the title back to the next source. */
export function renameTitle(rec: ManagerRecord, name: string | null): void {
  if (name) {
    rec.name = name;
    rec.title = name;
    rec.titleRank = TITLE_RANK.rename;
    return;
  }
  delete rec.name;
  if (rec.titleRank !== TITLE_RANK.rename) return;
  delete rec.title;
  delete rec.titleRank;
  mergeTitle(rec, resolveChatTitle(rec));
}

/** The title a fork starts with: its parent record's (matched by session id), so a fork keeps the chat's title. */
export function forkTitle(managers: readonly ManagerRecord[], parent: string): Pick<ManagerRecord, "title" | "titleRank"> {
  const p = managers.find((m) => (m.sessionId ?? m.id) === parent || m.id === parent);
  return p?.title ? { title: p.title, titleRank: p.titleRank ?? TITLE_RANK.fallback } : {};
}

/** The one-time backfill at host state load: titles every record without one from what the record knows; a titled record is left alone, so a second run changes nothing. Returns how many it titled. */
export function backfillTitles(managers: ManagerRecord[]): number {
  let n = 0;
  for (const m of managers) if (!m.title?.trim() && mergeTitle(m, resolveChatTitle(m))) n++;
  return n;
}

/** The `title` verb's args, checked: 1-CHAT_TITLE_MAX characters, a rank below an owner rename (only `rename` sets that), `dropPrompt` never with rank 3. 400 otherwise. */
export function titleArgs(a: Record<string, unknown>): SavedTitle {
  const title = typeof a.title === "string" ? a.title.trim() : "";
  if (!title || Array.from(title).length > CHAT_TITLE_MAX) throw new CliError(`title: use 1-${CHAT_TITLE_MAX} characters`);
  if (a.rank !== TITLE_RANK.sessionName && a.rank !== TITLE_RANK.prompt && a.rank !== TITLE_RANK.fallback) throw new CliError("rank: use 2, 3 or 4");
  if (a.dropPrompt !== undefined && (a.dropPrompt !== true || a.rank === TITLE_RANK.prompt)) throw new CliError("dropPrompt: only true, with rank 2 or 4");
  return { title, rank: a.rank, ...(a.dropPrompt ? { dropPrompt: true as const } : {}) };
}

/** Applies a title the dashboard sent (`title` verb): a dropped prompt title is replaced, anything else merged; true when `rec` changed. */
export const applySavedTitle = (rec: Pick<ManagerRecord, "title" | "titleRank">, t: SavedTitle): boolean => (t.dropPrompt ? dropPromptTitle(rec, t) : mergeTitle(rec, t));
