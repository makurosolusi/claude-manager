import { isAbsolute } from "node:path";
import { SHA256_KEY } from "../attachments/attachments.types.ts";
import { CliError } from "../cli.error.ts";
import { imageBlocks } from "../host/chat.attachments.ts";
import { projectRootOf } from "../host/pins.ts";
import { createIdea, deleteIdea, getIdea, IdeaConflict, listIdeas, picturePath, updateIdea, type IdeaChange, type NewPicture } from "../ideas/ideas.store.ts";
import { IDEAS_API, type Idea, type IdeaList, type IdeaTake } from "../ideas/ideas.types.ts";
import { sniffImage } from "../workspace.image.ts";
import { MAX_ATTACHMENTS } from "../workspace.limits.ts";
import type { ApiModule } from "./api.routes.ts";
import { isPrivacy, maskPaths, pathOfId, privatePath } from "./privacy.state.ts";
import { isObject } from "./tasks.api.write.ts";
import { refuseAgent } from "./terminal.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { cleanName, stageImage } from "./workspace.upload.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// /api/ideas: the owner's unsent ideas, for his page and paired devices only, never an agent. GET ?root= lists; POST keeps one;
// PATCH /:id (If-Match: rev for text and pictures) and DELETE /:id change it; POST /:id/take stages its pictures for the box
// again; GET /pictures/:sha serves one picture. Shapes: ideas/ideas.types.ts.

const ITEM = /^\/api\/ideas\/([\w-]{8,64})$/;
const TAKE = /^\/api\/ideas\/([\w-]{8,64})\/take$/;
const PICTURES = `${IDEAS_API}/pictures/`;
const MAX_BYTES = 1024 * 1024;
/** Longest preview kept per picture (a data URL); a longer one is left out, the picture itself is kept. */
const THUMB_MAX_CHARS = 60_000;
const NAME_ID = /^[\w-]{8,64}$/;
const HTTP = { created: 201, badRequest: 400, forbidden: 403, notFound: 404, notAllowed: 405 } as const;
const NO_STORE = { headers: { "cache-control": "no-store" } };
const MASKED_REFUSED = "This idea has a path that privacy mode hides: turn privacy mode off to edit or discuss it.";

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const invalid = (message: string) => new CliError(message, 1, "invalid");

/** The project of a box: its folder's project root, or "" for a box without one. */
function projectOf(root: unknown): string {
  if (root === "") return "";
  if (typeof root !== "string") throw invalid("root: expected a project folder, or an empty string");
  const path = pathOfId(root);
  if (!isAbsolute(path)) throw invalid("root: expected an absolute project folder");
  return projectRootOf(path);
}

/** An idea as the page may see it. */
function shown(idea: Idea): Idea {
  if (!isPrivacy()) return idea;
  const text = maskPaths(idea.text);
  return {
    ...idea, text, project: idea.project && privatePath(idea.project),
    pictures: idea.pictures.map((p) => (p.name ? { ...p, name: maskPaths(p.name) } : p)),
    ...(text !== idea.text ? { masked: true as const } : {}),
  };
}

/** A stored picture by `sha`, else the staged upload `id`; type and size are checked as for any upload. */
async function pictureOf(input: unknown): Promise<NewPicture> {
  if (!isObject(input)) throw invalid("pictures: expected objects with a sha or an upload id");
  const { id, sha, name, thumb } = input;
  const meta = {
    ...(typeof name === "string" && name ? { name: cleanName(name) } : {}),
    ...(typeof thumb === "string" && thumb.startsWith("data:image/") && thumb.length <= THUMB_MAX_CHARS ? { thumb } : {}),
  };
  if (typeof sha === "string" && SHA256_KEY.test(sha) && (await Bun.file(picturePath(sha)).exists())) {
    const content = new Uint8Array(await Bun.file(picturePath(sha)).arrayBuffer());
    const type = sniffImage(content);
    if (!type) throw invalid(`picture ${sha} is not a png, jpeg, gif or webp image`);
    return { sha, mime: type.mediaType, content, ...meta };
  }
  if (typeof id !== "string") throw invalid("pictures: a picture is no longer stored and has no upload id");
  const [block] = await imageBlocks([id]);
  const content = new Uint8Array(Buffer.from(block!.source.data, "base64"));
  return { sha: new Bun.CryptoHasher("sha256").update(content).digest("hex"), mime: block!.source.media_type, content, ...meta };
}

async function picturesOf(value: unknown): Promise<NewPicture[]> {
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) throw invalid(`pictures: expected a list of at most ${MAX_ATTACHMENTS}`);
  return Promise.all(value.map(pictureOf));
}

async function create(b: Record<string, unknown>): Promise<Response> {
  if (typeof b.id !== "string" || !NAME_ID.test(b.id)) throw invalid("id: expected 8 to 64 letters, digits or dashes");
  if (typeof b.text !== "string") throw invalid("text: expected a string");
  const { idea, created } = createIdea({ id: b.id, project: projectOf(b.root), text: b.text, pictures: await picturesOf(b.pictures ?? []) });
  return Response.json({ idea: shown(idea) }, { status: created ? HTTP.created : 200 });
}

async function changeOf(b: Record<string, unknown>, ifMatch: string | null): Promise<IdeaChange> {
  if (b.text !== undefined && typeof b.text !== "string") throw invalid("text: expected a string");
  if (b.after !== undefined && b.after !== null && typeof b.after !== "string") throw invalid("after: expected an idea id or null");
  if (b.discussed !== undefined && typeof b.discussed !== "boolean") throw invalid("discussed: expected true or false");
  if (b.sentUuid !== undefined && (typeof b.sentUuid !== "string" || !NAME_ID.test(b.sentUuid))) throw invalid("sentUuid: expected a message id");
  if (b.deleted !== undefined && b.deleted !== false) throw invalid("deleted: only false (restore); DELETE deletes");
  const rev = ifMatch?.replace(/"/g, "");
  return {
    text: b.text, after: b.after, discussed: b.discussed, sentUuid: b.sentUuid, restore: b.deleted === false,
    ...(rev && /^\d+$/.test(rev) ? { rev: Number(rev) } : {}),
    ...(b.root !== undefined ? { project: projectOf(b.root) } : {}),
    ...(b.pictures !== undefined ? { pictures: await picturesOf(b.pictures) } : {}),
  };
}

/** True when the page only ever saw this idea's text masked. */
const hiddenText = (id: string) => shown(getIdea(id)).masked === true;

/** Stages the idea's pictures again, so the box can send them. */
async function take(id: string): Promise<Response> {
  if (hiddenText(id)) return fail(HTTP.forbidden, MASKED_REFUSED);
  const idea = getIdea(id);
  const images: IdeaTake["images"] = [];
  for (const p of idea.pictures) {
    const file = Bun.file(picturePath(p.sha));
    const found = await file.exists();
    const staged = found ? stageImage(new Uint8Array(await file.arrayBuffer()), p.name) : crypto.randomUUID();
    images.push({ id: staged, sha: p.sha, ...(p.name ? { name: p.name } : {}), ...(p.thumb ? { thumb: p.thumb } : {}), ...(found ? {} : { expired: true }) });
  }
  return Response.json({ text: idea.text, rev: idea.rev, images } satisfies IdeaTake, NO_STORE);
}

async function picture(sha: string): Promise<Response> {
  const file = Bun.file(picturePath(sha));
  if (!SHA256_KEY.test(sha) || !(await file.exists())) return fail(HTTP.notFound, "picture not found");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) return fail(HTTP.notFound, "picture not found");
  return new Response(bytes, {
    headers: { "content-type": type.mediaType, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-disposition": "inline" },
  });
}

function list(url: URL): Response {
  const root = url.searchParams.get("root");
  const found = listIdeas(projectOf(root ?? undefined));
  return Response.json({ open: found.open.map(shown), discussed: found.discussed.map(shown), deleted: found.deleted.map(shown) } satisfies IdeaList, NO_STORE);
}

/** A thrown error as an answer; a conflict carries the stored idea. */
function answer(err: unknown, what: string): Response {
  if (err instanceof IdeaConflict) return fail(409, err.message, { idea: shown(err.idea) });
  return errorResponse(err, what);
}

export const ideasModule: ApiModule = {
  matches: (p) => clean(p) === IDEAS_API || clean(p).startsWith(`${IDEAS_API}/`),
  isWrite(method, pathname) {
    const p = clean(pathname);
    if (method === "POST") return p === IDEAS_API || TAKE.test(p);
    return (method === "PATCH" || method === "DELETE") && ITEM.test(p);
  },
  async read(_db, url, req, session) {
    const refused = refuseAgent(req);
    if (refused) return refused;
    const path = clean(url.pathname);
    try {
      // An <img> cannot send the token, so a picture is guarded by the origin, as a chat attachment is.
      if (path.startsWith(PICTURES)) {
        const site = req?.headers.get("sec-fetch-site");
        if (site && site !== "same-origin" && site !== "none") return fail(HTTP.forbidden, "forbidden origin");
        return await picture(path.slice(PICTURES.length));
      }
      const denied = checkRead(req, session);
      if (denied) return denied;
      return path === IDEAS_API ? list(url) : fail(HTTP.notFound, "not found");
    } catch (err) {
      return answer(err, `GET ${IDEAS_API}`);
    }
  },
  async write(req, _db, pathname, session, port) {
    const refused = refuseAgent(req);
    if (refused) return refused;
    const path = clean(pathname);
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: ideasModule.isWrite(req.method, path), maxBytes: MAX_BYTES });
    if (!checked.ok) return checked.res;
    const body = isObject(checked.body) ? checked.body : {};
    try {
      if (path === IDEAS_API) return await create(body);
      const taken = TAKE.exec(path);
      if (taken) return await take(taken[1]!);
      const id = ITEM.exec(path)![1]!;
      if (req.method === "DELETE") return Response.json({ idea: shown(deleteIdea(id)) });
      if (body.text !== undefined && hiddenText(id)) return fail(HTTP.forbidden, MASKED_REFUSED);
      return Response.json({ idea: shown(updateIdea(id, await changeOf(body, req.headers.get("if-match")))) });
    } catch (err) {
      return answer(err, `${req.method} ${path}`);
    }
  },
};
