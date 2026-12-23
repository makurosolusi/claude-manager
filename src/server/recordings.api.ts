import { CliError, REASON_STATUS } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { segmentAudio, stagePart } from "../notes/notes.rec.store.ts";
import { REC_PART_MAX_BYTES, type RecordingVerbs, type RecPartQuery, type RecPartResult } from "../notes/notes.rec.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostDownResponse } from "./host.down.ts";
import { noteAuthorOf } from "./notes.api.ts";
import { maskNotes } from "./notes.privacy.ts";
import { isPrivacy } from "./privacy.state.ts";
import { projectParam } from "./tasks.api.ts";
import { isObject } from "./tasks.api.write.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// /api/recordings: the recording of a note (docs/plans/record-to-note.md; the answers' shapes are in notes.rec.types.ts). People's voices:
// the owner's page or paired device only, an agent caller gets 409 before anything is read. The host does the work and checks the values.
//   GET    /api/recordings/active            -> RecActiveResult
//   GET    /api/recordings/:note             -> RecDetail (403 in privacy mode)
//   GET    /api/recordings/:note/audio/:n    -> the audio of one segment (403 in privacy mode)
//   POST   /api/recordings                   RecStartBody -> 201 RecActive | 409 rec-active, rec-disk
//   POST   /api/recordings/:note/parts       ?RecPartQuery, raw audio body -> RecPartTaken | 409 RecPartRefused
//   POST   /api/recordings/:note/state       { action } -> RecStateResult | 409 rec-over
//   POST   /api/recordings/:note/retry       RecRetryBody -> RecStateResult | 409
//   POST   /api/recordings/:note/fix         RecFixBody -> RecFixResult | 409 no text there (403 in privacy mode)
//   DELETE /api/recordings/:note/audio      -> RecDropResult | 409 rec-active

const BASE = "/api/recordings";
const ACTIVE = `${BASE}/active`;
const NOTE = /^\/api\/recordings\/(\w{8,32})$/;
const AUDIO = /^\/api\/recordings\/(\w{8,32})\/audio$/;
const SEGMENT = /^\/api\/recordings\/(\w{8,32})\/audio\/(\d{1,4})$/;
const ACTION = /^\/api\/recordings\/(\w{8,32})\/(parts|state|retry|fix)$/;
const HTTP = { created: 201, badRequest: 400, forbidden: 403, notFound: 404, conflict: 409 } as const;
export const REC_AGENT_REFUSED = "Only the owner can do this: recordings hold people's voices. Ask them.";
export const REC_PRIVACY_REFUSED = "Recordings are hidden in privacy mode.";

export type RecHostCaller = <V extends keyof RecordingVerbs>(verb: V, args: RecordingVerbs[V]["args"]) => Promise<RecordingVerbs[V]["result"]>;
const defaultCall: RecHostCaller = (verb, args) => hostCall({ verb, args } as HostCall) as Promise<never>;

const fail = (error: string, status: number = HTTP.badRequest) => Response.json({ error }, { status });
const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const isWrite = (method: string, p: string) => (method === "POST" && (p === BASE || ACTION.test(p))) || (method === "DELETE" && AUDIO.test(p));

/** An error as HTTP with its `code`, so the page can tell a running recording from a full disk; a 409 of a part without `why` means "send it again". */
function failure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  const code = err instanceof HostCallError || err instanceof CliError ? err.code : undefined;
  const status = err instanceof HostCallError ? err.status : err instanceof CliError ? REASON_STATUS[err.reason] : null;
  if (status === null) throw err;
  return Response.json({ error: (err as Error).message, ...(code ? { code } : {}) }, { status });
}
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

function partQuery(q: URLSearchParams): RecPartQuery | Response {
  const num = (key: string) => (/^\d{1,16}$/.test(q.get(key) ?? "") ? Number(q.get(key)) : NaN);
  const out = { seg: num("seg"), part: num("part"), at: num("at"), ms: num("ms") };
  for (const [key, v] of Object.entries(out)) if (Number.isNaN(v)) return fail(`${key}: expected a whole number`);
  return { ...out, ...(q.get("cut") === null ? {} : { cut: q.get("cut") as RecPartQuery["cut"] }) };
}

export function makeRecordingsModule(call: RecHostCaller): ApiModule {
  const agentRefused = (req: Request | undefined) => (req && callerOfRequest(req)?.agent ? fail(REC_AGENT_REFUSED, HTTP.conflict) : undefined);

  function audio(note: string, n: number): Response {
    const found = segmentAudio(note, n);
    if (!found) return fail("no audio", HTTP.notFound);
    // only the bytes rec.json counts: what is past them is an unfinished write
    return new Response(Bun.file(found.path).slice(0, found.bytes), { headers: { "Content-Type": found.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }

  async function post(req: Request, path: string, body: unknown): Promise<Response> {
    const b = isObject(body) ? body : {};
    if (path === BASE) {
      for (const key of ["project", "title"]) if (b[key] !== undefined && typeof b[key] !== "string") return fail(`${key}: expected a string`);
      const title = (b.title as string | undefined)?.trim() || undefined;
      return json(maskNotes(await call("notes.rec.start", { project: projectParam((b.project as string | undefined) ?? null), title, by: noteAuthorOf(req) })), HTTP.created);
    }
    const [, note, action] = ACTION.exec(path) as unknown as [string, string, string];
    if (action === "state") return json(await call("notes.rec.state", { note, action: b.action as never })); // the host checks what these bodies say
    if (action === "retry") return json(await call("notes.rec.retry", { note, what: b.what as never, overCap: b.overCap === true }));
    if (action === "fix") return isPrivacy() ? fail(REC_PRIVACY_REFUSED, HTTP.forbidden) : json(await call("notes.rec.fix", { note, n: b.n as never, text: b.text as never }));
    const query = partQuery(new URL(req.url).searchParams);
    if (query instanceof Response) return query;
    const r: RecPartResult = await call("notes.rec.part", { ...query, note, mime: (req.headers.get("content-type") ?? "").trim(), staged: stagePart(body as Uint8Array) });
    return json(r, r.ok ? 200 : HTTP.conflict);
  }

  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: (method, p) => isWrite(method, clean(p)),
    async read(_db, url, req, session) {
      const path = clean(url.pathname);
      const denied = agentRefused(req) ?? checkRead(req, session);
      if (denied) return denied;
      try {
        if (path === ACTIVE) return json(maskNotes(await call("notes.rec.active", {})));
        const seg = SEGMENT.exec(path);
        const note = NOTE.exec(path);
        if (!seg && !note) return fail("not found", HTTP.notFound);
        if (isPrivacy()) return fail(REC_PRIVACY_REFUSED, HTTP.forbidden);
        return seg ? audio(seg[1]!, Number(seg[2])) : json(await call("notes.rec.get", { note: note![1]! }));
      } catch (err) {
        return failure(err);
      }
    },
    async write(req: Request, _db, pathname: string, session: WriteSession, port: number) {
      const path = clean(pathname);
      const refused = agentRefused(req);
      if (refused) return refused;
      const raw = ACTION.exec(path)?.[2] === "parts";
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, path), ...(raw ? { raw: true, maxBytes: REC_PART_MAX_BYTES } : {}) });
      if (!checked.ok) return checked.res;
      try {
        if (req.method === "DELETE") return json(await call("notes.rec.drop", { note: AUDIO.exec(path)![1]! }));
        return await post(req, path, checked.body);
      } catch (err) {
        return failure(err);
      }
    },
  };
}

export const recordingsModule: ApiModule = makeRecordingsModule(defaultCall);
