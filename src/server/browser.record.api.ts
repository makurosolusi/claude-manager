import { auditBrowser, exitNote } from "../browser/browser.audit.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { RECORD_MAX_SECONDS, recordClip, recordSeconds, recordSummary } from "../browser/browser.record.ts";
import { isSessionId, readSession } from "../browser/browser.registry.ts";
import type { Caller } from "../control/control.caller.ts";
import { CliError } from "../cli.error.ts";
import { fail, STATUS } from "./policy.api.ts";

// POST /api/browser/sessions/:id/record { seconds? } -> { path, bytes, seconds, summary } (owner only; routed and guarded by browser.api.ts)
// The Browser page's Record button: the same recording as `claude-manager browser record`, a .webm in the browser shots folder.
// The request answers when the clip is saved. The owner's own click is the order for the length above 30 s.

export const RECORD_RE = /^\/api\/browser\/sessions\/([^/]+)\/record$/;
const OWNER_CLICK = "the owner pressed Record on the dashboard's Browser page";
const BAD_GATEWAY = 502;
const sleepMs = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Checks the body, records and answers with the file; 400 on a bad id or length, 404 for no such session, 409 on a Log in session. */
export async function recordRoute(id: string, body: unknown, caller: Caller, deps: BrowserDeps, sleep: (ms: number) => Promise<void> = sleepMs): Promise<Response> {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  const raw = (body as { seconds?: unknown } | null)?.seconds;
  if (raw !== undefined && typeof raw !== "number") return fail(STATUS.badRequest, "seconds: expected a number");
  let seconds: number;
  try {
    seconds = recordSeconds(raw, OWNER_CLICK);
  } catch (err) {
    return fail(STATUS.badRequest, `seconds: a whole number from 1 to ${RECORD_MAX_SECONDS} (${(err as Error).message})`);
  }
  const rec = readSession(id);
  if (!rec) return fail(STATUS.notFound, `no browser session ${id}`);
  if (rec.login) return fail(STATUS.conflict, `${id} is a Log in session; finish the login first`);
  const run = (...rest: string[]) => deps.run(["--session", id, ...rest]);
  try {
    const clip = await recordClip(id, seconds, { start: (path) => run("record", "start", path), stop: () => run("record", "stop"), now: deps.now, sleep });
    auditBrowser({ verb: "record", decision: "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id, by: caller.id, note: `${seconds}s` });
    return Response.json({ ...clip, summary: recordSummary(clip) });
  } catch (err) {
    auditBrowser({ verb: "record", decision: "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id, by: caller.id, note: exitNote(err instanceof CliError ? err.exitCode : 1), result: "error" });
    return fail(BAD_GATEWAY, (err as Error).message.slice(0, 300));
  }
}
