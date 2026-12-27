import type { Database } from "bun:sqlite";
import { withoutMarks } from "../attachments/picture.marks.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { THANKS } from "../speech/speech.clean.ts";
import type { ChannelOrigin } from "../telegram/telegram.types.ts";
import { stripPointing } from "./pointing.line.ts";
import { cutWords, discussedAgain, fileRows } from "./tasks.inbox.ts";
import { repliedTask } from "./tasks.reply.ts";
import { addHistory, setOrigin, upsertTask } from "./tasks.store.ts";
import type { TasksHost } from "./tasks.sync.ts";
import { OPEN_STATUSES, REQUEST_TITLE_MAX, TASK_COMMENT_MAX } from "./tasks.types.ts";

// No owner request disappears (docs/plans/your-requests-build.md, stage 3): a message no manager filed is filed by the host once
// its chat is idle after a turn. Plain rules, no model, and no manager is told or woken.

/** A chat must have been quiet this long after a turn before its rows are filed: a queued message starts its turn within it. */
export const AUTOFILE_QUIET_MS = 60_000;
/** `filed_by` of what the host filed itself. */
export const HOST_FILER = "host";
const RUNNING = new Set(["running", "stopping", "paused"]);
/** Words that open a plain question, English and Indonesian. A request phrased as one ("can you …?", "bisa …?") is not among them. */
const ASKS = /^(what|why|how|when|where|who|which|is|are|does|do|did|apa|apakah|kenapa|mengapa|bagaimana|gimana|kapan|di ?mana|siapa|berapa)\b/i;
/** More openers, only for words about a finished request, where the cost of a miss is that the request opens again. */
const ASKS_DONE = /^(sudah|udah|already|has|have|was|were)\b/i;
const THANKS_PHRASE = new RegExp(`\\b(?:${[...THANKS, "thx"].join("|")})\\b`, "gu");
/** Words that may stand beside a thank-you without asking for anything. */
const PRAISE = new Set(["banyak", "sudah", "udah", "mantap", "keren", "bagus", "ok", "oke", "okay", "sip", "siap", "ya", "great", "nice", "good", "perfect"]);
const MIN_SENTENCE_WORDS = 3;

/** A turn of the chat ended well; kept in the database so a host restart does not forget it. */
export function turnEnded(db: Database, managerId: string, at: number): void {
  db.run("INSERT INTO task_turns (manager_id, ended_at) VALUES (?, ?) ON CONFLICT(manager_id) DO UPDATE SET ended_at = MAX(ended_at, excluded.ended_at)", [managerId, at]);
}

interface Row { id: number; managerId: string; project: string; cwd: string; channel: string; text: string; at: number }

/** His own words: no pointing line, no picture marks. */
const own = (text: string): string => withoutMarks(stripPointing(text)).trim();
const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
/** For comparing two messages: letters and numbers only, lower case. */
const plainKey = (text: string): string => own(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const isPlainQuestion = (text: string): boolean => {
  const all = sentences(own(text));
  return all.length > 0 && ASKS.test(all[0]!) && all.every((s) => s.endsWith("?"));
};

/** True when every sentence is only a thank-you or a question, so nothing in it asks for work. */
function onlyThanksOrAsks(text: string): boolean {
  return sentences(own(text)).every((s) => {
    const lower = s.toLowerCase();
    const rest = lower.replace(THANKS_PHRASE, "").replace(/^[^\p{L}\p{N}]+/u, "");
    if (rest.endsWith("?")) return ASKS.test(rest) || ASKS_DONE.test(rest);
    return rest !== lower && rest.split(/[^\p{L}\p{N}]+/u).every((w) => !w || PRAISE.has(w));
  });
}

/** One line from his first sentence that says something, cut at a word; secrets are masked. */
export function hostTitle(text: string): string {
  const all = sentences(own(text));
  const first = all.find((s) => s.split(/\s+/).length >= MIN_SENTENCE_WORDS) ?? all[0] ?? "";
  return cutWords(redactSecrets(first.replace(/\s+/g, " ")).replace(/[.!,;:]+$/, ""), REQUEST_TITLE_MAX);
}

/** The open owner request of the project that says exactly this, by its title or one of his messages on it; else null. */
function duplicateOf(db: Database, project: string, text: string): number | null {
  const key = plainKey(text);
  if (key.split(" ").length < MIN_SENTENCE_WORDS) return null;
  const said = db.query<{ id: number; text: string }, string[]>(`WITH open AS (SELECT id, title FROM tasks WHERE project = ? AND source = 'owner' AND parent_id IS NULL
      AND (kind = 'request' OR kind IS NULL) AND status IN (${OPEN_STATUSES.map(() => "?").join(",")}))
    SELECT id, title AS text FROM open UNION ALL SELECT o.id, i.text FROM open o JOIN task_inbox i ON i.task_id = o.id AND i.state IN ('filed','merged')
    ORDER BY id`).all(project, ...OPEN_STATUSES);
  return said.find((s) => plainKey(s.text) === key)?.id ?? null;
}

export interface AutofileDeps {
  db: Database;
  host: Pick<TasksHost, "list" | "workNow" | "workerList">;
  now: () => number;
  log: (line: string) => void;
  originOf?: (managerId: string, at: number) => ChannelOrigin | null;
}

/**
 * Up to when the chat's open rows may be filed: the end of its last turn once it is quiet; everything old enough for a chat that
 * is gone; null while it works or before any turn ended.
 */
function fileableBefore(d: AutofileDeps, managerId: string, live: ReadonlySet<string>): number | null {
  const quiet = d.now() - AUTOFILE_QUIET_MS;
  if (!live.has(managerId)) return quiet;
  if (d.host.workNow?.(managerId).working || d.host.workerList(managerId).some((w) => RUNNING.has(w.status))) return null;
  const ended = d.db.query<{ at: number }, [string]>("SELECT ended_at AS at FROM task_turns WHERE manager_id = ?").get(managerId)?.at;
  return ended === undefined || ended > quiet ? null : ended;
}

function file(d: AutofileDeps, r: Row): void {
  const fileDeps = { db: d.db, now: d.now, ...(d.originOf ? { originOf: d.originOf } : {}) };
  if (!own(r.text) || isPlainQuestion(r.text)) return void fileRows(fileDeps, { ids: [r.id], action: "question", by: HOST_FILER });
  const about = repliedTask(d.db, r.project, r.text);
  const open = !!about && OPEN_STATUSES.includes(about.status);
  const again = !!about && !open && discussedAgain([r], about.id);
  if (again && onlyThanksOrAsks(r.text)) return void fileRows(fileDeps, { ids: [r.id], action: "question", by: HOST_FILER });
  const into = about && (open || again) ? about.id : duplicateOf(d.db, r.project, r.text);
  if (into !== null) return void fileRows(fileDeps, { ids: [r.id], action: "merge", into, by: HOST_FILER });
  d.db.transaction(() => {
    if (!d.db.query("SELECT 1 FROM task_inbox WHERE id = ? AND state = 'open'").get(r.id)) return;
    const now = d.now();
    const { task, created } = upsertTask(d.db, { project: r.project, cwd: r.cwd, managerId: r.managerId, scope: r.project, title: hostTitle(r.text), source: "owner",
      extId: `req:${r.id}`, kind: "request", status: "backlog" }, HOST_FILER, now);
    if (created) addHistory(d.db, task.id, { kind: "comment", new: r.text.slice(0, TASK_COMMENT_MAX), why: "owner request" }, HOST_FILER, now);
    const origin = r.channel === "telegram" ? d.originOf?.(r.managerId, r.at) : null;
    if (origin) setOrigin(d.db, task.id, origin);
    d.db.run("UPDATE task_inbox SET state = 'filed', task_id = ?, filed_at = ?, filed_by = ? WHERE id = ?", [task.id, now, HOST_FILER, r.id]);
  }).immediate();
}

/** Files the open rows of every idle chat. Only the owner's own messages are rows of the web and Telegram channels. */
export function autofile(d: AutofileDeps): void {
  const rows = d.db.query<Row, []>(`SELECT id, manager_id AS managerId, project, cwd, channel, text, at FROM task_inbox
    WHERE state = 'open' AND channel IN ('web','telegram') ORDER BY at, id`).all();
  if (!rows.length) return;
  const live = new Set(d.host.list().map((m) => m.id));
  for (const [managerId, of] of Map.groupBy(rows, (r) => r.managerId)) {
    const before = fileableBefore(d, managerId, live);
    if (before === null) continue;
    for (const r of of.filter((x) => x.at < before)) {
      try {
        file(d, r);
      } catch (err) {
        d.log(`tasks: filing inbox row ${r.id} of manager ${managerId} failed: ${(err as Error).message}`);
      }
    }
  }
}
