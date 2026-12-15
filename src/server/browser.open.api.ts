import type { BrowserDeps } from "../browser/browser.deps.ts";
import { openAsOwner } from "../browser/browser.owner.ts";
import type { StoredSession } from "../browser/browser.registry.ts";
import type { Caller } from "../control/control.caller.ts";
import { fail, STATUS } from "./policy.api.ts";

// POST /api/browser/sessions {profile, url?, login?} -> { session } (owner only; routed and guarded by browser.api.ts).
// Opens a headless browser the owner holds from the start (New browser, Log in to a profile).

const optional = (v: unknown, type: "string" | "boolean") => v === undefined || typeof v === type;

/** Checks the body and opens the session; 400 on a bad body, 409 when the cap is full or a login's profile is busy. */
export async function openRoute(body: unknown, caller: Caller, deps: BrowserDeps, view: (s: StoredSession) => unknown): Promise<Response> {
  const b = (body ?? {}) as { profile?: unknown; url?: unknown; login?: unknown };
  if (typeof b.profile !== "string") return fail(STATUS.badRequest, "profile: expected a string");
  if (!optional(b.url, "string")) return fail(STATUS.badRequest, "url: expected a string");
  if (!optional(b.login, "boolean")) return fail(STATUS.badRequest, "login: expected a boolean");
  const url = typeof b.url === "string" && b.url.trim() ? b.url.trim() : undefined;
  const rec = await openAsOwner({ profile: b.profile, url, login: b.login === true }, caller, deps);
  return Response.json({ session: view(rec) });
}
