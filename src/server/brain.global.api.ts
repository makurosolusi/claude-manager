import { budgetUse } from "../brain/brain.inject.ts";
import { readGlobal } from "../brain/brain.global.store.ts";
import { type Actor, actorOfBy, addNote, confirmNote, decideCandidate, editNote, moveNote, pinNote, removeNote } from "../brain/brain.memory.ts";
import { type ApprovalVia, candidatesView } from "../brain/brain.profile.ts";
import { BRAIN_KEY_RE } from "../brain/brain.paths.ts";
import { BRAIN_STALE_CODE, readBrain } from "../brain/brain.store.ts";
import { toSectionId } from "../brain/brain.update.ts";
import { CliError } from "../cli.error.ts";
import { actorOf, callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostErrorResponse, isObject } from "./managers.service.ts";
import { checkWrite } from "./write.guard.ts";

// Global brain notes and the promotion candidates (v2.2.0). The server writes `_global.json` itself, under the memory
// lock: global notes need no host. A page's write is the owner's, a command's its caller's.

const BASE = "/api/brain/_global";
const ITEMS = `${BASE}/items`;
const ITEM_ROUTE = /^\/api\/brain\/_global\/items\/(g\d{1,9})$/;
const CANDIDATE_ROUTE = /^\/api\/brain\/_global\/candidates\/(g\d{1,9})$/;
const MOVE = `${BASE}/move`;
const ITEM_ACTIONS = ["edit", "pin", "unpin", "remove", "confirm"];

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const bad = (error: string) => Response.json({ error }, { status: 400 });
const isWritePath = (p: string) => [ITEMS, MOVE].includes(clean(p)) || ITEM_ROUTE.test(clean(p)) || CANDIDATE_ROUTE.test(clean(p));
const keyOk = (k: unknown): k is string => typeof k === "string" && BRAIN_KEY_RE.test(k);

/** GET: notes, candidates and the etag; with `?key=` also that project's budget use. */
function read(url: URL): Response {
  if (clean(url.pathname) !== BASE) return Response.json({ error: "no such route" }, { status: 404 });
  const { brain, etag } = readGlobal(new Date());
  const key = url.searchParams.get("key");
  if (key !== null && !keyOk(key)) return bad("key: expected a project brain key");
  return Response.json({ items: brain.items, candidates: candidatesView(brain), expired: brain.expired ?? [], etag, ...(key ? { budget: budgetUse(readBrain(key), undefined, brain) } : {}) });
}

/** One validated write by `actor`, made through `via`; a 400 Response for bad input. An agent's pin, approval, removal or move is refused (brain.memory.ts). */
async function apply(path: string, b: Record<string, unknown>, actor: Actor, via: ApprovalVia, etag?: string): Promise<unknown> {
  if (path === ITEMS) {
    if (typeof b.text !== "string") return bad("text: expected a string");
    return addNote({ scope: "global", text: b.text, actor, pinned: b.pinned === true, via, ...(typeof b.evidence === "string" ? { evidence: b.evidence } : {}), ...(etag ? { etag } : {}) });
  }
  if (path === MOVE) {
    if (b.from !== "global" && b.from !== "project") return bad('from: expected "global" or "project"');
    if (typeof b.id !== "string" || !/^[gb]\d{1,9}$/.test(b.id)) return bad("id: expected a note id");
    if (!keyOk(b.key)) return bad("key: expected a project brain key");
    const section = b.section === undefined ? undefined : toSectionId(b.section);
    if (section === null) return bad("section: unknown section");
    return moveNote(b.from, b.id, actor,b.key, section, etag);
  }
  const cand = CANDIDATE_ROUTE.exec(path);
  if (cand) {
    if (b.action !== "promote" && b.action !== "dismiss") return bad('action: expected "promote" or "dismiss"');
    return { item: await decideCandidate(cand[1]!, b.action === "promote", new Date(), etag, actor, via) };
  }
  const id = ITEM_ROUTE.exec(path)![1]!;
  if (!ITEM_ACTIONS.includes(b.action as string)) return bad(`action: expected one of ${ITEM_ACTIONS.join(", ")}`);
  if (b.action === "edit" && typeof b.text !== "string") return bad("text: expected a string");
  if (b.action === "edit") return editNote("global", id, b.text as string, actor, undefined, new Date(), etag, undefined, via);
  if (b.action === "confirm") return confirmNote(id, actor, via, new Date(), etag);
  if (b.action === "remove") return removeNote("global", id, actor,undefined, new Date(), etag);
  return pinNote("global", id, b.action === "pin", actor, undefined, new Date(), etag, via);
}

export const globalBrainModule: ApiModule = {
  matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
  isWrite: (method, p) => method === "POST" && isWritePath(p),
  read: (_db, url) => read(url),
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(pathname) });
    if (!checked.ok) return checked.res;
    const b = isObject(checked.body) ? checked.body : {};
    if (b.etag !== undefined && typeof b.etag !== "string") return bad("etag: expected a string");
    try {
      // A request a command or tool built in this process (`app change`) is no click, also when it says it is the owner's terminal.
      const via = callerOfRequest(req) ? "cli" : "dashboard";
      const out = await apply(clean(pathname), b, actorOfBy(actorOf(req)), via, b.etag); // the etag is checked under the memory lock
      return out instanceof Response ? out : Response.json({ result: out, etag: readGlobal().etag });
    } catch (err) {
      if (err instanceof CliError && err.exitCode === BRAIN_STALE_CODE) return Response.json({ error: err.message }, { status: BRAIN_STALE_CODE });
      return hostErrorResponse(err, "global brain write");
    }
  },
};
