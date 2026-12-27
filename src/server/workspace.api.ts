import { HOST_NOTE_SQL, titleText } from "../control/message.mark.ts";
import type { Database } from "bun:sqlite";
import { knownProjects } from "../claude/claude.projects.ts";
import { openedFolders } from "../claude/projects.opened.ts";
import { PLAIN_AGENT } from "../host/chat.argv.ts";
import { commandLine } from "../host/chat.events.tasks.ts";
import { projectLabel, sessionName } from "../host/session.name.ts";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { MANUAL_SQL } from "../db/sessions.archive.repository.ts";
import type { ApiModule } from "./api.routes.ts";
import { sayingTitles } from "./chat.title.facts.ts";
import { classifyProject } from "../projects/projects.classify.ts";
import { pathOfId } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";
import { defaultCaller, withMarks, type HostCaller } from "./workspace.http.ts";
import { resolveRoot } from "./workspace.path.ts";
import { MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES, saveIntoProject, stageImage } from "./workspace.upload.ts";
import { imageTooLargeText } from "../workspace.limits.ts";
import { DEFAULT_IMAGE_NAME, UPLOAD_PART_BYTES, uploadPart } from "./upload.parts.ts";

// /api/workspace/{roots,upload} (PLAN/workspace phase 1B). Same gate as manager chat writes: Host, Origin, token, device pairing.

const BASE = "/api/workspace";
const ROOTS = `${BASE}/roots`;
const UPLOAD = `${BASE}/upload`;
const HISTORY = `${BASE}/history`;
const HISTORY_PAGE = 30;
const HISTORY_PAGE_MAX = 100;
const TITLE_CHARS = 80;
const DEFAULT_DIR = "uploads";
const HTTP_SERVER_ERROR = 500;
const HTTP_TOO_LARGE = 413;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });

/** The folders the page may browse: the known projects (`openedAt` on those added with Open Folder), ids as /api/claude/projects shows them. */
function roots(db: Database): Response {
  const opened = new Map(openedFolders().map((f) => [f.path, f.openedAt]));
  return Response.json({ roots: knownProjects(db).map(({ cwd, name, path_display, manager }) => ({ id: cwd, name, path_display, manager, openedAt: opened.get(pathOfId(cwd)), kind: classifyProject(pathOfId(cwd)).kind })) });
}

/** A project id (as /api/claude/projects shows it) to the real folder; the id must be one of the known projects. */
export function rootById(db: Database, id: string): string {
  const known = knownProjects(db);
  const hit = known.find((p) => p.cwd === id);
  if (!hit) throw new CliError("root: not a known project folder", 1, "not_found");
  return resolveRoot(pathOfId(hit.cwd), known.map((p) => pathOfId(p.cwd)));
}

/** `?root=<project id>` to the real folder. */
export function rootParam(db: Database, url: URL): string {
  const id = url.searchParams.get("root");
  if (!id) throw new CliError("root: expected a project id from GET /api/workspace/roots");
  return rootById(db, id);
}

/** One past chat of the project: the id to resume, a title and when it last moved. */
export interface HistoryItem { sessionId: string; title: string; lastTs: string | null; agent: string }

/** The `first` column of a `sessions s` query: the owner's first prompt of the chat. */
export const FIRST_PROMPT_SQL = `(SELECT p.text FROM prompts p WHERE p.session_id = s.id AND p.agent_id IS NULL AND p.text IS NOT NULL ORDER BY ${HOST_NOTE_SQL}, p.ts LIMIT 1)`;

/** A slash-command replay may open with this block, before its `<command-name>`. */
const COMMAND_MESSAGE_RE = /^\s*<command-message>[^<]*<\/command-message>/;

/** Stored title or prompt text as one plain line: a command replay reads as the command ("/compact"), other markup tags are dropped. */
export function titleLine(text: string | null): string {
  const own = titleText(text ?? "").replace(COMMAND_MESSAGE_RE, "");
  return (commandLine(own) ?? own.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** A chat's title: Claude's own, else the first words of the first prompt, else the agent and project name. */
export const chatTitle = (r: { title: string | null; first: string | null; main_agent: string | null }, root: string): string =>
  titleLine(r.title) || titleLine(r.first).slice(0, TITLE_CHARS) || sessionName({ role: r.main_agent || PLAIN_AGENT, project: projectLabel(root) });

/**
 * GET /api/workspace/history?root=&before=&limit=: every recorded session of the project, newest first. `before` is the last
 * `lastTs` of the previous page. A title is Claude's own, else the first words of the first prompt. Sessions archived by hand
 * (`sessions archive`) are left out, or are the only ones with `archived=only` (the rail's Archived view).
 */
function history(db: Database, url: URL): Response {
  const root = rootParam(db, url);
  const raw = pathOfId(url.searchParams.get("root")!); // the DB keeps the path as Claude recorded it, which may differ from the real one
  const before = url.searchParams.get("before") ?? "9999";
  const asked = Number(url.searchParams.get("limit"));
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, HISTORY_PAGE_MAX) : HISTORY_PAGE;
  const archived = url.searchParams.get("archived") === "only" ? 1 : 0;
  const rows = db.query<{ id: string; title: string | null; main_agent: string | null; first: string | null; last_ts: string | null }, [string, string, string, number, number]>(
    `SELECT s.id, s.title, s.main_agent, s.last_ts, ${FIRST_PROMPT_SQL} AS first
     FROM sessions s WHERE s.project_cwd IN (?, ?) AND COALESCE(s.last_ts, '') < ? AND ${MANUAL_SQL("s")} = ? ORDER BY s.last_ts DESC LIMIT ?`,
  ).all(root, raw, before, archived, limit + 1);
  const page = rows.slice(0, limit).map((r) => ({ ...r, title: chatTitle(r, root) }));
  const better = sayingTitles(db, page); // "baru" says nothing: his first message that does names the chat
  const items: HistoryItem[] = page.map((r) => ({
    sessionId: r.id, title: better.get(r.id) ?? r.title, lastTs: r.last_ts, agent: r.main_agent || PLAIN_AGENT, // a session recorded without an agent was a plain Claude chat
  }));
  return Response.json({ items, next: rows.length > limit ? (items.at(-1)?.lastTs ?? null) : null });
}

/** A chat image over the cap says its size and the limit in plain words; without a declared length the guard's answer stays. */
function chatTooLarge(req: Request, res: Response): Response {
  const declared = Number(req.headers.get("content-length"));
  if (res.status !== HTTP_TOO_LARGE || !(declared > 0)) return res;
  return fail(HTTP_TOO_LARGE, imageTooLargeText(new URL(req.url).searchParams.get("name") || DEFAULT_IMAGE_NAME, declared));
}

async function upload(req: Request, db: Database, pathname: string, session: Parameters<ApiModule["write"]>[3], port: number, call: HostCaller): Promise<Response> {
  const url = new URL(req.url);
  const chat = url.searchParams.get("chat") === "1";
  const parted = url.searchParams.has("upload");
  const maxBytes = parted ? UPLOAD_PART_BYTES : chat ? MAX_IMAGE_BYTES : MAX_UPLOAD_BYTES;
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === UPLOAD && req.method === "POST", raw: true, maxBytes });
  if (!checked.ok) return chat && !parted ? chatTooLarge(req, checked.res) : checked.res;
  const bytes = checked.body as Uint8Array;
  const save = async (file: Uint8Array): Promise<object> => {
    if (chat) return { id: stageImage(file, url.searchParams.get("name")) };
    const root = rootParam(db, url);
    // Marks are best-effort: a host that is down never blocks an upload, the response just says tracked:false.
    // `dir=` (empty) is the project root, as the Files tree sends it; no `dir` at all is the composer's attachment, filed under uploads/.
    const dir = url.searchParams.get("dir") ?? DEFAULT_DIR;
    const { value: saved, tracked } = await withMarks(call, root, "Upload", () => saveIntoProject(root, dir, url.searchParams.get("name") ?? "", file));
    return { ...saved, bytes: file.byteLength, tracked };
  };
  try {
    if (parted) return await uploadPart(url, bytes, chat, save);
    return Response.json(await save(bytes), { status: 201 });
  } catch (err) {
    if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
    console.error(`workspace: POST ${UPLOAD}: ${(err as Error).message}`);
    return fail(HTTP_SERVER_ERROR, `POST ${UPLOAD}: ${(err as Error).message}`);
  }
}

/** The module, with the host caller (Undo marks around uploads) injectable for tests. */
export const makeWorkspaceModule = (call: HostCaller): ApiModule => ({
  matches: (p) => [ROOTS, UPLOAD, HISTORY].includes(clean(p)),
  isWrite: (method, p) => method === "POST" && clean(p) === UPLOAD,
  read: (db, url) => {
    const path = clean(url.pathname);
    if (path === ROOTS) return roots(db);
    if (path !== HISTORY) return fail(405, "method not allowed");
    try {
      return history(db, url);
    } catch (err) {
      if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
      throw err;
    }
  },
  write: (req, db, pathname, session, port) => upload(req, db, pathname, session, port, call),
});

export const workspaceModule: ApiModule = makeWorkspaceModule(defaultCaller);
