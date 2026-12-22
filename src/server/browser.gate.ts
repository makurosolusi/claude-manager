import { answerGate } from "../browser/browser.gate.ts";
import { isSessionId, readSession, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import type { BrowserAsk, BrowserCursor,BrowserGate, OwnerPoint } from "../browser/browser.types.ts";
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
  const gate = s.gate && s.gate.answer === null ? { ...s.gate, key: "", name: hide ? "" : s.gate.name } : null;
  const pointed = s.pointed ? { ...s.pointed, text: hide ? "" : s.pointed.text } : null;
  return { cursor, gate, pointed, ask: s.ask ?? null, deviceNote: s.deviceNote ?? null };
}

/** Records the answer; 400 on a bad body, 404 for no such session, 409 when nothing waits for an answer. */
export function gateRoute(id: string, body: unknown, now: number): Response {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  const allow = (body as { allow?: unknown } | null)?.allow;
  if (typeof allow !== "boolean") return fail(STATUS.badRequest, "allow: expected true or false");
  if (!readSession(id)) return fail(STATUS.notFound, `no browser session ${id}`);
  let answered = false;
  const rec = updateSession(id, (s) => void (answered = answerGate(s, allow, now)));
  if (!rec) return fail(STATUS.notFound, `browser session ${id} was closed`);
  if (!answered) return fail(STATUS.conflict, `nothing in ${id} waits for your answer`);
  return Response.json({ gate: { verb: rec.gate?.verb ?? "", answer: rec.gate?.answer ?? null } });
}
