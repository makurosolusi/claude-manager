import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { projectParam } from "../claude/claude.projects.ts";
import { fileView, resolveFile } from "../claude/file.resolve.ts";
import { listMemory } from "../claude/memory.read.ts";
import { editMdFile } from "../claude/md.write.ts";
import { writeMemoryFile } from "../claude/memory.write.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// CLAUDE.md, rules, imports and auto memory for the Claude page (PLAN/17 §4). GET /file?id= serves any listed file
// (memory, skill or command) masked; PUT /memory edits only the four canonical CLAUDE.md files; PUT /file edits user
// and project skills, commands and rules (PLAN/18 §9).

const CLAUDE_PATH = "/api/claude";
const MEMORY_PATH = `${CLAUDE_PATH}/memory`;
const FILE_PATH = `${CLAUDE_PATH}/file`;
const ID_RE = /^[0-9a-f]{16}$/;
const NOT_CANONICAL = "only ~/.claude/CLAUDE.md, ./CLAUDE.md, ./.claude/CLAUDE.md and ./CLAUDE.local.md can be edited here; edit this file in your editor";

async function answer(db: Database, url: URL, path: string): Promise<Response> {
  return path === MEMORY_PATH ? Response.json(await listMemory(projectParam(db, url)?.cwd ?? null)) : readFileView(db, url);
}

async function readFileView(db: Database, url: URL): Promise<Response> {
  const project = projectParam(db, url);
  const id = url.searchParams.get("id") ?? "";
  if (!ID_RE.test(id)) return fail(STATUS.badRequest, "id: expected a 16-character file id from a list");
  const file = await resolveFile(project, id);
  // A listed file outside the project, claudeDir and plugin roots (a symlink out) is not served: same 404 as unknown.
  return file?.servable ? Response.json(await fileView(file)) : fail(STATUS.notFound, "unknown file id for this project");
}

/** `{ id, text }` from the PUT body, or a 400 message. */
function parseBody(body: unknown): { id: string; text: string } | string {
  const b = body as { id?: unknown; text?: unknown } | null;
  if (typeof b?.id !== "string" || !ID_RE.test(b.id)) return "id: expected a 16-character file id";
  if (typeof b.text !== "string") return "text: expected a string";
  return { id: b.id, text: b.text };
}

/** PUT /memory (the four canonical CLAUDE.md files) or PUT /file (user and project skills, commands and rules). */
async function putMemory(req: Request, db: Database, body: unknown, path: string): Promise<Response> {
  const ifMatch = req.headers.get("if-match");
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
  const parsed = parseBody(body);
  if (typeof parsed === "string") return fail(STATUS.badRequest, parsed);
  const project = projectParam(db, new URL(req.url));
  if (path === FILE_PATH) return Response.json(await editMdFile(project, parsed.id, parsed.text, ifMatch));
  const file = await resolveFile(project, parsed.id);
  if (!file) return fail(STATUS.notFound, "unknown file id for this project");
  if (!file.canonical) throw new CliError(NOT_CANONICAL, 1, "conflict");
  await writeMemoryFile(file.path, ifMatch, parsed.text, file.entry.scope);
  return Response.json(await fileView(file));
}

export const claudeMemoryModule: ApiModule = {
  matches: (p) => [MEMORY_PATH, FILE_PATH].includes(trim(p)),
  isWrite: (m, p) => m === "PUT" && [MEMORY_PATH, FILE_PATH].includes(trim(p)),
  read(db, url) {
    const path = trim(url.pathname);
    if (path !== MEMORY_PATH && path !== FILE_PATH) return undefined;
    return answer(db, url, path).catch((err: unknown) => errorResponse(err, `GET ${path}`));
  },
  async write(req, db, pathname, session, port) {
    const path = trim(pathname);
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: req.method === "PUT" && [MEMORY_PATH, FILE_PATH].includes(path) });
    if (!checked.ok) return checked.res;
    try {
      return await putMemory(req, db, checked.body, path);
    } catch (err) {
      return errorResponse(err, `PUT ${path}`);
    }
  },
};
