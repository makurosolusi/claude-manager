import { maskText } from "../claude/secret.mask.ts";
import { callerOfRequest } from "./access.guard.ts";
import { isPrivacy } from "./privacy.state.ts";
import { checkRead, TOKEN_HEADER, type WriteSession } from "./write.guard.ts";

// Notes in privacy mode (screenshots): what a note says is masked on the way out, a masked note cannot be saved back, and a picture is not served.

const FORBIDDEN = 403;
/** The note fields that hold what the owner wrote (the rest is ids, hashes and times, which the mask would damage). */
const TEXT_KEYS = new Set(["title", "body", "text", "path", "tags", "tag", "excerpt"]);
/** Left out altogether: what the owner said aloud is hidden, not masked. */
const HIDDEN_KEYS: ReadonlySet<string> = new Set(["spoken", "heard"]);
export const PRIVACY_WRITE_REFUSED = "Notes are read-only in privacy mode: turn it off to edit titles, text and tags.";

const mask = (s: string) => maskText(s, { prose: true }).text;

/** `value` with the owner's text masked at any depth (tags included) while privacy mode is on; unchanged otherwise. */
export function maskNotes<T>(value: T, key = ""): T {
  if (!isPrivacy()) return value;
  if (typeof value === "string") return (TEXT_KEYS.has(key) ? mask(value) : value) as T;
  if (Array.isArray(value)) return value.map((v) => maskNotes(v, key)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([k]) => !HIDDEN_KEYS.has(k)).map(([k, v]) => [k, maskNotes(v, k)])) as T;
  return value;
}

/** True when an update would rewrite text the owner only saw masked (title, body, tags), or add spoken text; pin alone is fine. */
export function refusesMaskedWrite(verb: string, args: unknown): boolean {
  if (!isPrivacy()) return false;
  if (verb === "notes.voice.add") return true;
  if (verb !== "notes.update") return false;
  const a = args as { title?: unknown; body?: unknown; tags?: unknown };
  return a.title !== undefined || a.body !== undefined || a.tags !== undefined;
}

/**
 * Who may fetch a picture. An <img> cannot send the token, so the dashboard's own page (Sec-Fetch-Site: same-origin) is let in;
 * a request that carries the token is checked like any read. An agent, another site, a bare client and privacy mode are refused.
 */
export function checkAsset(req: Request | undefined, session: WriteSession | undefined): Response | undefined {
  const deny = (error: string) => Response.json({ error }, { status: FORBIDDEN });
  if (!req || !session) return deny("missing request context");
  if (isPrivacy()) return deny("pictures are hidden in privacy mode");
  if (callerOfRequest(req)?.agent) return deny("owner's page only");
  if (req.headers.has(TOKEN_HEADER)) return checkRead(req, session);
  if (session.readOnly || session.token === null) return deny("dashboard is read-only (started with --read-only)");
  return req.headers.get("sec-fetch-site") === "same-origin" ? undefined : deny("forbidden origin");
}
