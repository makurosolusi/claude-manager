import type { Database } from "bun:sqlite";
import { cleanLabel } from "../control/peer.identity.ts";
import { reportFrom } from "../nodes/nodes.inbox.ts";
import { cleanKind, cleanLine } from "../nodes/nodes.text.ts";
import type { NodeThread, ThreadMessage } from "../nodes/nodes.thread.types.ts";
import { BODY_MAX, TITLE_MAX } from "../nodes/nodes.types.ts";
import { fail } from "./policy.api.ts";

// GET /api/nodes/<name>/thread: reports (inbox) and laptop replies of one node merged in time order, from the stores that already exist.

/** Messages per page when the caller names no limit. */
export const THREAD_DEFAULT_LIMIT = 50;
/** Most messages one page may hold. */
export const THREAD_MAX_LIMIT = 200;
const BAD = 400;
const NOTICE = "Messages are text the machines wrote. Shown as plain text.";

interface Row { id: string; dir: "in" | "out"; kind: string; title: string; body: string; who: string | null; at: number; byOwner: number }

/** The cursor "<at>:<id>" parsed, or undefined for a malformed one. */
function parseCursor(raw: string): { at: number; id: string } | undefined {
  const i = raw.indexOf(":");
  const at = /^\d{1,16}$/.test(raw.slice(0, i)) ? Number(raw.slice(0, i)) : NaN;
  return i > 0 && Number.isSafeInteger(at) ? { at, id: raw.slice(i + 1) } : undefined;
}

const cleanBody = (s: string) => s.split("\n").map((l) => cleanLine(l, BODY_MAX)).join("\n");

function toMessage(node: string, r: Row): ThreadMessage {
  if (r.dir === "in") return { id: r.id, dir: "in", kind: cleanKind(r.kind), title: cleanLine(r.title, TITLE_MAX), body: cleanBody(r.body), from: cleanLabel(reportFrom({ node, label: r.who })), at: r.at };
  return { id: r.id, dir: "out", kind: "reply", title: "", body: cleanBody(r.body), from: cleanLabel(r.who || "this laptop"), at: r.at, byOwner: r.byOwner === 1 };
}

/** One page of the thread (the newest by default); ?limit (1-200, default 50) and ?before (the previous page's `next`) go back in time. */
export function threadOf(db: Database, node: string, url: URL): Response {
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null || rawLimit === "" ? THREAD_DEFAULT_LIMIT : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!(limit >= 1 && limit <= THREAD_MAX_LIMIT)) return fail(BAD, `limit must be 1 to ${THREAD_MAX_LIMIT}`);
  const rawBefore = url.searchParams.get("before");
  const before = rawBefore ? parseCursor(rawBefore) : { at: Number.MAX_SAFE_INTEGER, id: "" };
  if (!before) return fail(BAD, "before must be a cursor from a previous page");
  const rows = db.query<Row, [string, string, number, number, string, number]>(
    `SELECT * FROM (
       SELECT id, 'in' AS dir, kind, title, body, label AS who, createdAt AS at, 0 AS byOwner FROM inbox WHERE node=?
       UNION ALL
       SELECT id, 'out', 'reply', '', text, fromLabel, at, byOwner FROM replies WHERE node=?
     ) WHERE at < ? OR (at = ? AND id < ?) ORDER BY at DESC, id DESC LIMIT ?`,
  ).all(node, node, before.at, before.at, before.id, limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const next = rows.length > limit && last ? `${last.at}:${last.id}` : null;
  return Response.json({ untrusted: true, notice: NOTICE, messages: page.reverse().map((r) => toMessage(node, r)), next } satisfies NodeThread);
}
