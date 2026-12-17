import type { Database } from "bun:sqlite";
import { cleanLabel } from "../control/peer.identity.ts";
import { reportFrom } from "../nodes/nodes.inbox.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { cleanKind, cleanLine } from "../nodes/nodes.text.ts";
import type { NodeThread, ThreadMessage } from "../nodes/nodes.thread.types.ts";
import { BODY_MAX, TITLE_MAX } from "../nodes/nodes.types.ts";
import { fail } from "./policy.api.ts";

// GET /api/nodes/<name>/thread (on the laptop: a node's reports from `inbox`, and what this laptop sent from `replies`) and
// GET /api/nodes/_principal/thread (on a node: its own reports from `outbox`, and what the laptop sent from `inbound`),
// merged in time order from the stores that already exist.

/** Messages per page when the caller names no limit. */
export const THREAD_DEFAULT_LIMIT = 50;
/** Most messages one page may hold. */
export const THREAD_MAX_LIMIT = 200;
/** The path word a node's dashboard uses for the conversation with its principal; not a valid node name, so it cannot hide one. */
export const PRINCIPAL_PATH_WORD = "_principal";
const BAD = 400;
const NOTICE = "Messages are text the machines wrote. Shown as plain text.";

interface Row { id: string; dir: "in" | "out"; kind: string; title: string; body: string; who: string | null; at: number; byOwner: number }

// Both sides give id, dir, kind, title, body, who, at, byOwner; paging and order are the same.
const LAPTOP_SIDE = `SELECT id, 'in' AS dir, kind, title, body, label AS who, createdAt AS at, 0 AS byOwner FROM inbox WHERE node=$node AND (kind='ask' OR thread IS NOT NULL OR id IN (SELECT thread FROM replies WHERE node=$node))
  UNION ALL SELECT id, 'out', 'reply', '', text, fromLabel, at, byOwner FROM replies WHERE node=$node`;
const NODE_SIDE = `SELECT id, 'in' AS dir, kind, title, body, label AS who, createdAt AS at, 0 AS byOwner FROM outbox WHERE kind='ask' OR thread IS NOT NULL OR id IN (SELECT thread FROM inbound)
  UNION ALL SELECT id, 'out', 'reply', title, text, fromLabel, receivedAt, 0 FROM inbound`;

/** The cursor "<at>:<id>" parsed, or undefined for a malformed one. */
function parseCursor(raw: string): { at: number; id: string } | undefined {
  const i = raw.indexOf(":");
  const at = /^\d{1,16}$/.test(raw.slice(0, i)) ? Number(raw.slice(0, i)) : NaN;
  return i > 0 && Number.isSafeInteger(at) ? { at, id: raw.slice(i + 1) } : undefined;
}

const cleanBody = (s: string) => s.split("\n").map((l) => cleanLine(l, BODY_MAX)).join("\n");

/** A stored row as the page shows it; `fallback` names the writer when the row has no label. */
function toMessage(fallback: string, r: Row): ThreadMessage {
  if (r.dir === "in") return { id: r.id, dir: "in", kind: cleanKind(r.kind), title: cleanLine(r.title, TITLE_MAX), body: cleanBody(r.body), from: cleanLabel(reportFrom({ node: fallback, label: r.who })), at: r.at };
  return { id: r.id, dir: "out", kind: "reply", title: cleanLine(r.title, TITLE_MAX), body: cleanBody(r.body), from: cleanLabel(r.who || fallback), at: r.at, byOwner: r.byOwner === 1 };
}

/** One page, newest first from ?before (default: the newest); the messages come back oldest first. A 400 for a bad ?limit or ?before. */
function pageOf(db: Database, sql: string, binds: Record<string, string>, fallback: string, url: URL): NodeThread | Response {
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null || rawLimit === "" ? THREAD_DEFAULT_LIMIT : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!(limit >= 1 && limit <= THREAD_MAX_LIMIT)) return fail(BAD, `limit must be 1 to ${THREAD_MAX_LIMIT}`);
  const rawBefore = url.searchParams.get("before");
  const before = rawBefore ? parseCursor(rawBefore) : { at: Number.MAX_SAFE_INTEGER, id: "" };
  if (!before) return fail(BAD, "before must be a cursor from a previous page");
  const rows = db.query<Row, Record<string, string | number>>(
    `SELECT * FROM (${sql}) WHERE at < $at OR (at = $at AND id < $id) ORDER BY at DESC, id DESC LIMIT $limit`,
  ).all({ ...binds, at: before.at, id: before.id, limit: limit + 1 });
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  const next = rows.length > limit && last ? `${last.at}:${last.id}` : null;
  return { untrusted: true, notice: NOTICE, messages: shown.reverse().map((r) => toMessage(fallback, r)), next };
}

/** The laptop's conversation with `node`. */
export function threadOf(db: Database, node: string, url: URL): Response {
  const p = pageOf(db, LAPTOP_SIDE, { node }, node, url);
  return p instanceof Response ? p : Response.json(p);
}

/** A node's conversation with its principal; `principal` is null when this machine is not a node (nothing to show). */
export function principalThreadOf(db: Database, url: URL): Response {
  const principal = readRole()?.principals[0]?.name ?? null;
  if (principal === null) return Response.json({ principal, untrusted: true, notice: NOTICE, messages: [], next: null });
  const p = pageOf(db, NODE_SIDE, {}, principal, url);
  return p instanceof Response ? p : Response.json({ principal: cleanLabel(principal), ...p });
}
