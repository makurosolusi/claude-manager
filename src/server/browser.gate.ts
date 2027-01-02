import { auditBrowser } from "../browser/browser.audit.ts";
import { answerGate } from "../browser/browser.gate.ts";
import { keepStep } from "../browser/browser.ordered.ts";
import { isSessionId, readSession, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import type { BrowserAsk, BrowserCursor,BrowserGate, OwnerPoint } from "../browser/browser.types.ts";
import type { Caller } from "../control/control.caller.ts";
import { permissionTarget, sharedWithAgent } from "./browser.permissions.api.ts";
import { fail, STATUS } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";

// POST /api/browser/sessions/:id/gate { allow } -> { gate } (owner only; routed and guarded by browser.api.ts)
// The owner's Yes or No to an action the agent's command held (src/browser/browser.gate.ts). The agent runs the same
// command again: a yes lets it through once, a no refuses it once.
// Also the live view's part of a session (cursor, pending gate, pointing, a site's question) as the dashboard push sends it.

export const GATE_RE = /^\/api\/browser\/sessions\/([^/]+)\/gate$/;

/** What the page sees of the manager's hands: page text is left out in privacy mode, and only a gate still waiting shows. */
export function handsView(s: StoredSession): { cursor: BrowserCursor | null; gate: BrowserGate | null; pointed: OwnerPoint | null; ask: BrowserAsk | null; deviceNote: string | null } {
  const hide = isPrivacy();
  const cursor = s.cursor ? { ...s.cursor, label: hide ? "" : s.cursor.label } : null;
  const gate = s.gate && s.gate.answer === null ? { ...s.gate, key: "", name: hide ? "" : s.gate.name, about: undefined } : null;
  const pointed = s.pointed ? { ...s.pointed, text: hide ? "" : s.pointed.text } : null;
  return { cursor, gate, pointed, ask: s.ask ?? null, deviceNote: s.deviceNote ?? null };
}

const CHANGED = "The question changed before your answer arrived. Read the new one and answer again.";

/** His No counts for the chat's later sessions and for the desktop too. His answer stands also when this cannot be written. */
async function keepNo({ chat, does, place }: NonNullable<BrowserGate["about"]>, now: number): Promise<void> {
  try {
    await keepStep(chat, { how: "no", does, place }, now);
  } catch (err) {
    console.error(`browser: keep the owner's No for ${chat}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Records the answer; 400 on a bad body, 404 for no such session, 409 when nothing waits for an answer, a yes could be the
 * agent's own click, or the waiting question is not the one answered (`at`; without it, the one waiting when the request came in).
 */
export async function gateRoute(id: string, body: unknown, host: string, caller: Caller, now: number): Promise<Response> {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  const { allow, at } = (body ?? {}) as { allow?: unknown; at?: unknown };
  if (typeof allow !== "boolean") return fail(STATUS.badRequest, "allow: expected true or false");
  if (at !== undefined && !Number.isFinite(at)) return fail(STATUS.badRequest, "at: expected the time of the question");
  const before = readSession(id);
  if (!before) return fail(STATUS.notFound, `no browser session ${id}`);
  const asked = at ?? before.gate?.at;
  const shared = allow ? await sharedWithAgent(permissionTarget.watch, host) : null;
  if (shared) return shared;
  let answered = false;
  let changed = false;
  const rec = updateSession(id, (s) => {
    changed = s.gate?.answer === null && s.gate.at !== asked;
    if (!changed) answered = answerGate(s, allow, now);
  });
  if (!rec) return fail(STATUS.notFound, `browser session ${id} was closed`);
  if (changed) return fail(STATUS.conflict, CHANGED, "question-changed");
  if (!answered) return fail(STATUS.conflict, `nothing in ${id} waits for your answer`, "not-waiting");
  const verb = rec.gate?.verb ?? "", about = rec.gate?.about;
  if (!allow && about) await keepNo(about, now);
  auditBrowser({ verb: "gate", decision: allow ? "allow" : "deny", session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id, by: caller.id, note: `${allow ? "yes" : "no"}:${verb}` });
  return Response.json({ gate: { verb, answer: rec.gate?.answer ?? null } });
}
