import { resolvePage } from "../attachments/attachments.resolve.ts";
import type { AttachmentRef } from "../attachments/attachments.types.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { withTurnLinks } from "../host/turn.links.ts";
import { withTurnParts } from "../host/turn.parts.store.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { findTranscript, readPage, type TranscriptPage, type UiMessage } from "../managers/transcript.read.ts";
import { sectionsOf, type TopicMark } from "../managers/topic.mark.ts";
import { ownWords } from "../policy/own.words.ts";
import { cleanPiece, matterBlock, type Matter, type Piece } from "../tasks/matter.line.ts";
import { stripPointing } from "../tasks/pointing.line.ts";
import { ID_ONLY, splitReply } from "../tasks/reply.line.ts";
import type { RequestDetail } from "../tasks/requests.types.ts";
import { INBOX_TEXT_MAX, TASK_COMMENT_MAX, type TaskDetail } from "../tasks/tasks.types.ts";
import type { MessageTask } from "../tasks/tasks.verbs.types.ts";
import { hostCallAs } from "./managers.service.ts";

// GET /api/managers/:id/matter: the whole matter behind a message or a request (docs/plans/discuss-again.build.md), read
// only, every piece already cleaned so the page lists what it sends.

const ROWS_PER_PAGE = 50;
const PAGES_MAX = 100;
/** UTF-8 bytes of the whole block. */
export const MATTER_BYTES_MAX = 16 * 1024;
/** Room the header line and the closing blank line take. */
const HEADER_ROOM = 100;
const OWN_MAX = 8000;
const ANSWER_MAX = 4000;
const OLD_ANSWER_MAX = 600;
/** No piece is shortened below this to make the block fit. */
const SHRUNK_MIN = 200;
const LEFT_MAX = 9999;
const TASK_PARAM = /^[1-9]\d{0,8}$/;

const fail = (status: number, error: string) => Response.json({ error }, { status });
const isNotFound = (err: unknown): boolean => err instanceof HostCallError && err.status === 404;

/** A row somebody said, the rows of one answer of the manager joined. */
interface Said {
  key: string;
  row: UiMessage;
  mine: boolean;
  text: string;
  marks: TopicMark[];
  answers: string[];
}

/** A message's own pictures: those sent along from an earlier one belong to that one. */
function ownPictures(images: readonly AttachmentRef[] | undefined): { images: AttachmentRef[] } | undefined {
  const own = images?.filter((i) => !i.earlier);
  return own?.length ? { images: own } : undefined;
}

/** A store that cannot be read leaves the transcript's own pictures. */
function withStoredImages(page: TranscriptPage, session: string): TranscriptPage {
  try {
    return resolvePage(page, session);
  } catch (err) {
    console.error(`matter: reading the image store for session ${session} failed: ${(err as Error).message}`);
    return page;
  }
}

/** Reads the chat's sessions newest first, one page at a time, yielding between pages so the server goes on answering. */
export function transcriptReader(sessions: readonly string[]) {
  const read: { session: string; items: UiMessage[] }[] = [];
  let at = 0, pages = 0, before: number | undefined, path: string | null = null;
  return {
    /** The next older page; null when there is no more. */
    async next(): Promise<UiMessage[] | null> {
      while (at < sessions.length && pages < PAGES_MAX) {
        const session = sessions[at]!;
        path ??= findTranscript(session);
        if (!path) {
          at++;
          continue;
        }
        await Bun.sleep(0);
        const page = readPage(path, { before, limit: ROWS_PER_PAGE, showUserText: true });
        pages++;
        if (read.at(-1)?.session !== session) read.push({ session, items: [] });
        read.at(-1)!.items.unshift(...page.items);
        if (page.before === null) {
          at++;
          path = null;
          before = undefined;
        } else before = page.before;
        return page.items;
      }
      return null;
    },
    /** What was read, oldest first: his own words and the manager's answers. */
    said(): Said[] {
      const out = new Map<string, Said>();
      for (const { session, items } of [...read].reverse()) {
        const page = withTurnLinks(withTurnParts(withStoredImages({ items, before: null, skipped: 0 }, session), session), session);
        for (const row of page.items) {
          if (row.role === "notice") continue;
          const mine = row.role === "user";
          const pictureOnly = mine && !row.text.trim() && !!ownPictures(row.images);
          const words = pictureOnly ? "" : mine ? ownWords(row.text) : row.text.trim() ? row.text : null;
          const key = mine ? row.id : row.mid ?? row.id;
          if (words === null || !ID_ONLY.test(key)) continue;
          const had = out.get(key);
          if (!had) out.set(key, { key, row, mine, text: words, marks: row.marks ?? [], answers: row.answers ?? [] });
          else if (!mine) {
            had.marks = [...had.marks, ...(row.marks ?? []).map((m) => ({ ...m, at: m.at + had.text.length + 1 }))];
            had.text += `\n${words}`;
            had.answers = [...had.answers, ...(row.answers ?? [])];
          }
        }
      }
      return [...out.values()];
    },
  };
}
type Reader = ReturnType<typeof transcriptReader>;

const isRow = (m: UiMessage, id: string): boolean => m.id === id || m.mid === id;

/** Reads back to the message, and one page further for the rest of its answer and what stands before it. */
async function readTo(reader: Reader, message: string): Promise<void> {
  for (let page = await reader.next(); page; page = await reader.next()) {
    if (page.some((m) => isRow(m, message))) {
      await reader.next();
      return;
    }
  }
}

const pieceOf = (s: Said, kind: Piece["kind"], text = s.mine ? stripPointing(s.text) : s.text): Piece =>
  ({ id: s.key, mine: s.mine, at: s.row.ts, kind, text, ...(s.mine ? ownPictures(s.row.images) : undefined) });

async function taskOfMessages(uuids: string[]): Promise<number | null> {
  if (!uuids.length) return null;
  try {
    return (await hostCallAs<{ items: MessageTask[] }>({ verb: "tasks.byMessage", args: { uuids } })).items[0]?.taskId ?? null;
  } catch (err) {
    if (isNotFound(err)) return null; // the task system is off: it is a talk
    throw err;
  }
}

/** The request a message is about: the one it was filed as or names, the one the answer is marked or answers with; else null. */
async function taskBehind(pressed: Said): Promise<number | null> {
  if (pressed.mine) return (await taskOfMessages([pressed.key])) ?? splitReply(pressed.text).reply?.task ?? null;
  const marked = [...new Set(pressed.marks.map((m) => m.id))];
  return marked.length === 1 ? marked[0]! : taskOfMessages(pressed.answers);
}

interface Request { task: TaskDetail; detail: RequestDetail }

/** The owner request `id` of this project; null for any other task. */
async function requestOf(id: number, project: string): Promise<Request | null> {
  try {
    const task = await hostCallAs<TaskDetail>({ verb: "tasks.get", args: { id } });
    if (task.task.project !== project) return null;
    return { task, detail: await hostCallAs<RequestDetail>({ verb: "tasks.request", args: { id } }) };
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

interface Kept { at: number; text: string; cut: boolean; here: boolean; images?: AttachmentRef[] }

/** His messages on the request by uuid, from the inbox and his replies in its history, and those he took back. */
async function hisMessages(id: number, managerId: string, { task, detail }: Request): Promise<{ kept: Map<string, Kept>; withdrawn: Set<string> }> {
  const kept = new Map<string, Kept>();
  // An older host sends no uuid: such a message cannot be matched to the chat, so it is left out.
  for (const m of detail.messages) if (m.uuid) kept.set(m.uuid,{ at: m.at, text: m.text, cut: m.text.length >= INBOX_TEXT_MAX, here: m.managerId === managerId, ...ownPictures(m.images) });
  const replies = new Map<string, { at: number; text: string; rows: number }>();
  for (let page = task; ; ) {
    for (const h of page.history) {
      if (!h.ref?.startsWith("reply:")) continue;
      const uuid = h.ref.slice("reply:".length);
      // Newest first, so the last one met is his comment; a second row on it says he took the message back (tasks.reply.ts).
      replies.set(uuid, { at: h.at, text: String(h.new ?? ""), rows:(replies.get(uuid)?.rows ?? 0) + 1 });
    }
    if (page.historyNext === null) break;
    page = await hostCallAs<TaskDetail>({ verb: "tasks.get", args: { id, historyBefore: page.historyNext } });
  }
  const withdrawn = new Set<string>();
  for (const [uuid, r] of replies) {
    if (r.rows > 1) {
      withdrawn.add(uuid);
      kept.delete(uuid);
    } else if (!kept.has(uuid)) kept.set(uuid, { at: r.at, text: r.text, cut: r.text.length >= TASK_COMMENT_MAX, here: true });
  }
  return { kept, withdrawn };
}

/** The pieces of a request: his order and follow-ups, the last answer about it, and the pressed message. */
async function requestPieces(id: number, managerId: string, request: Request, reader: Reader, message: string | null): Promise<Piece[]> {
  const { kept, withdrawn } = await hisMessages(id, managerId, request);
  const missing = new Set([...kept].filter(([, k]) => k.here).map(([uuid]) => uuid));
  for (const s of reader.said()) missing.delete(s.key);
  // Answers come after their message: once his are all found, every answer to them was read.
  for (let page = await reader.next(); page; page = await reader.next()) {
    for (const m of page) missing.delete(m.id);
    if (!missing.size) break;
  }
  const said = reader.said();
  const byKey = new Map(said.map((s) => [s.key, s]));
  const mine = [...kept].sort(([, a], [, b]) => a.at - b.at).map(([uuid, k], i): Piece => {
    const found = byKey.get(uuid);
    const kind = i ? "said" : "order";
    if (found) return pieceOf(found, kind);
    return { id: uuid, mine: true, at: new Date(k.at).toISOString(), kind, text: k.text, ...(k.cut ? { cut: true as const } : {}), ...(k.images ? { images: k.images } : {}) };
  });
  const answers = said.filter((s) => !s.mine);
  const marked = answers.findLast((s) => s.marks.some((m) => m.id === id));
  const answer = marked ?? answers.findLast((s) => s.answers.some((u) => kept.has(u)));
  const pieces = [...mine];
  // Of an answer about several requests only this one's part goes along; without a mark for it, the whole answer.
  const answerPiece = (s: Said): Piece => pieceOf(s, "answer",
    s.marks.some((m) => m.id === id) ? sectionsOf(s.text, s.marks).filter((p) => p.id === id).map((p) => p.text).join("\n") : s.text);
  if (answer) pieces.push(answerPiece(answer));
  const pressed = message === null ? undefined : said.find((s) => isRow(s.row, message));
  if (pressed && !withdrawn.has(pressed.key) && !pieces.some((p) => p.id === pressed.key)) pieces.push(pressed.mine ? pieceOf(pressed, "said") : answerPiece(pressed));
  return pieces.filter((p) => ID_ONLY.test(p.id)).sort((a, b) => Date.parse(a.at ?? "") - Date.parse(b.at ?? ""));
}

/** The pressed message and what is linked to it, both ways: answers, what became of his message, and reply blocks. */
function talkPieces(said: readonly Said[], pressed: Said): Piece[] {
  const links = new Map<string, Set<string>>(said.map((s) => [s.key, new Set<string>()]));
  const join = (a: string, b: string | undefined) => {
    if (b === undefined || a === b || !links.has(a) || !links.has(b)) return;
    links.get(a)!.add(b);
    links.get(b)!.add(a);
  };
  for (const s of said) {
    for (const uuid of s.answers) join(s.key, uuid);
    if (!s.mine) continue;
    if (s.row.link?.state === "replied") join(s.key, s.row.link.reply);
    join(s.key, splitReply(s.text).reply?.id);
  }
  const found = new Set([pressed.key]);
  for (const key of found) for (const next of links.get(key)!) found.add(next);
  if (found.size === 1) {
    const i = said.findIndex((s) => s.key === pressed.key); // `pressed` is from an earlier said(), which builds new objects
    const other = pressed.mine ? said.slice(i + 1).find((s) => !s.mine) : said.slice(0, i).findLast((s) => s.mine);
    if (other) found.add(other.key);
  }
  return said.filter((s) => found.has(s.key)).map((s) => pieceOf(s, s.mine ? "said" : "answer"));
}

const headOf = (text: string, max: number): string => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

/** At most `max` characters, ending with a sentence or a line where one is in the second half. */
function shorten(text: string, max: number): string {
  const head = headOf(text, max);
  const end = [...head.matchAll(/[.!?…](?=\s)|(?=\n)/g)].at(-1);
  const at = end ? end.index + end[0].length : 0;
  return at > max / 2 ? head.slice(0, at).trimEnd() : `${headOf(text, max - 1).trimEnd()}…`;
}

const capped = (p: Piece, max: number): Piece => {
  const text = cleanPiece(p.text);
  return text.length <= max ? { ...p, text } : { ...p, text: cleanPiece(shorten(text, max)), cut: true };
};

const blockBytes = (p: Piece): number => {
  const block = matterBlock({ task: null, name: null, state: null, left: 0, pieces: [p] });
  return Buffer.byteLength(block.slice(block.indexOf("\n"), -2)); // its lines, each with the line break before it
};

/** The pieces cleaned and cut so that their block fits; the order and the pressed message are shortened, never dropped. */
function fit(all: readonly Piece[], pressedId: string | undefined): { pieces: Piece[]; left: number } {
  const newest = all.findLast((p) => p.kind === "answer")?.id;
  let pieces = all.map((p) => capped(p, p.mine ? OWN_MAX : p.id === newest || p.id === pressedId ? ANSWER_MAX : OLD_ANSWER_MAX)).filter((p) => p.text || p.images?.length);
  const sizes = new Map(pieces.map((p) => [p, blockBytes(p)]));
  let size = HEADER_ROOM + [...sizes.values()].reduce((a, b) => a + b, 0);
  let left = 0;
  const droppable = [
    ...pieces.filter((p) => p.kind === "answer" && p.id !== newest),
    ...pieces.filter((p) => p.kind === "said"),
  ].filter((p) => p.id !== pressedId);
  const dropped = new Set<Piece>();
  for (const p of droppable) {
    if (size <= MATTER_BYTES_MAX) break;
    dropped.add(p);
    size -= sizes.get(p)!;
    left++;
  }
  pieces = pieces.filter((p) => !dropped.has(p));
  for (const id of [newest, pressedId, pieces.find((p) => p.kind === "order")?.id]) {
    const i = pieces.findIndex((p) => p.id === id);
    while (i >= 0 && size > MATTER_BYTES_MAX && pieces[i]!.text.length > SHRUNK_MIN) {
      const next = capped(pieces[i]!, Math.max(SHRUNK_MIN, Math.floor(pieces[i]!.text.length * 0.8)));
      if (next.text.length >= pieces[i]!.text.length) break;
      size += blockBytes(next) - blockBytes(pieces[i]!);
      pieces[i] = next;
    }
  }
  return { pieces, left: Math.min(left, LEFT_MAX) };
}

/** The host's record of the chat; null when it knows none (a session outside the host, or no host). */
export async function recordOf(id: string): Promise<ManagerRecord | null> {
  try {
    return (await hostCallAs<{ manager: ManagerRecord }>({ verb: "status", args: { managerId: id } })).manager;
  } catch (err) {
    if (err instanceof HostDownError || isNotFound(err)) return null;
    throw err;
  }
}

/** The chat's sessions, the live one first, then the earlier ones newest first. */
export const sessionsOf = (id: string, record: ManagerRecord | null): string[] =>
  [record?.sessionId ?? id, ...Object.entries(record?.pastSessions ?? {}).sort(([, a], [, b]) => b.localeCompare(a)).map(([session]) => session)];

/** `GET /api/managers/:id/matter?message=<id>&task=<n>`. */
export async function matter(id: string, url: URL): Promise<Response> {
  const message = url.searchParams.get("message"), raw = url.searchParams.get("task");
  if (message === null && raw === null) return fail(400, "name a message or a task");
  if (message !== null && !ID_ONLY.test(message)) return fail(400, "invalid message: use the id of a message of this chat");
  if (raw !== null && !TASK_PARAM.test(raw)) return fail(400, "invalid task: use its number, such as 12");
  const record = await recordOf(id);
  const reader = transcriptReader(sessionsOf(id, record));
  if (message !== null) await readTo(reader, message);
  const found = message === null ? undefined : reader.said().find((s) => isRow(s.row, message));

  let task: number | null = null, request: Request | null = null;
  if (raw !== null) {
    task = Number(raw);
    request = record ? await requestOf(task, record.projectKey) : null;
    if (!request) return fail(404, `no request T-${task} in this project`);
  } else if (record && found) {
    task = await taskBehind(found);
    request = task === null ? null : await requestOf(task, record.projectKey);
  }

  let all: Piece[];
  if (request) all = await requestPieces(task!, id, request, reader, message);
  else if (found) all = talkPieces(reader.said(), found);
  else return fail(404, `no message ${message} in this chat`);

  const pressedId = message === null ? undefined : reader.said().find((s) => isRow(s.row, message))?.key;
  const row = request?.detail.row;
  return Response.json({
    task: request ? task : null,
    name: request ? row?.label ?? row?.title ?? request.detail.journey.title : null,
    state: request ? row?.state ?? request.detail.journey.state : null,
    ...fit(all, pressedId),
  } satisfies Matter);
}
