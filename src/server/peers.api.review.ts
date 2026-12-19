import type { Database } from "bun:sqlite";
import { searchMessages } from "../peers/peers.chat.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { storedMessage } from "../peers/peers.thread.ts";
import { auditPage, changeSettings, parseReviewId, REVIEW_STATES, reviewAct, reviewId, reviewList, type ReviewVerb } from "../peers/peers.review.command.ts";
import type { ReviewRow, ReviewState } from "../peers/peers.review.ts";
import { settingsView } from "../peers/peers.settings.ts";
import type { ChatCtx } from "../peers/peers.chat.types.ts";
import { fail, trim } from "./policy.api.ts";

// The friend-message review queue under /api/peers (peers.api.ts checks who may call; the writes are MANAGE_VERBS: this computer and
// the owner's tunnel, never a phone or an agent). The same functions run behind `claude-manager peers review | forward | ...`.
//   GET   /api/peers/review?state=waiting   { items, settings, untrusted }   (overdue items first become "expired")
//   POST  /api/peers/{forward,redirect,reject,reject-block}   { id: "<device>:<msg>", to? }   -> { item, delivered, relay? }
//   GET | PATCH /api/peers/message-settings   { talk, stopAll, expiryDays } or { talk, device | manager }   -> the settings + devicesOff
//   GET   /api/peers/audit?before=<seq>      { entries }   (ids and reason codes, never message text)
//   GET   /api/peers/search?q=<text>         { hits }      (at most 50, newest first; the text is other devices' words)

const REVIEW_ROUTE = /^\/api\/peers\/(review|audit|search|message-settings|forward|redirect|reject|reject-block)$/;
/** The review verbs the owner may run; the first four are POST routes, the last is PATCH. */
export const REVIEW_WRITE_VERBS = ["forward", "redirect", "reject", "reject-block", "message-settings"] as const;
const BAD_REQUEST = 400;

export const reviewVerbOf = (pathname: string): string | undefined => REVIEW_ROUTE.exec(trim(pathname))?.[1];
export const isReviewRoute = (pathname: string): boolean => REVIEW_ROUTE.test(trim(pathname));
/** True for a write on a review route: POST on a verb, PATCH on the settings. */
export function isReviewWrite(method: string, pathname: string): boolean {
  const v = reviewVerbOf(pathname);
  return v !== undefined && (v === "message-settings" ? method === "PATCH" : method === "POST" && (REVIEW_WRITE_VERBS as readonly string[]).includes(v));
}

/** The routes a GET answers: the list, the audit and the settings (the four action verbs are POST only). */
export const isReadVerb = (verb: string): boolean => verb === "review" || verb === "audit" || verb === "search" || verb === "message-settings";
const str =(v: unknown): string => (typeof v === "string" ? v : "");

/**
 * One item for the page: names come from the contact list, all other text is another device's and must be rendered as text. The
 * message's text and file reference come with it, read by (sender, id), so a message deep in a busy thread still shows.
 */
function itemOf(db: Database, r: ReviewRow, names: Map<string, string>) {
  const m = storedMessage(db, r.fromDevice, r.msgId);
  return { id: reviewId(r), ...r, tag: r.fromDevice.slice(0, 4), name: names.get(r.fromDevice) ?? null, text: m?.text ?? null, file: m?.file ?? null };
}

/** `me` (this device's id) is needed by search only, to label each sender as this device knows it. */
export function reviewRead(db: Database, verb: string, url: URL, me = ""): Response {
  if (verb === "message-settings") return Response.json(settingsView(db));
  if (verb === "search") return Response.json({ untrusted: true, hits: searchMessages(db, me, url.searchParams.get("q") ?? "") });
  if (verb === "audit") {
    const raw = url.searchParams.get("before");
    const before = raw === null ? undefined : Number(raw);
    if (before !== undefined && !Number.isSafeInteger(before)) return fail(BAD_REQUEST, "before must be the seq of the last row you saw");
    return Response.json({ untrusted: true, entries: auditPage(db, before) });
  }
  const state = url.searchParams.get("state") ?? "waiting";
  if (!(REVIEW_STATES as readonly string[]).includes(state)) return fail(BAD_REQUEST, `state is one of ${REVIEW_STATES.join(", ")}`);
  const names = new Map(listContacts(db).map((c) => [c.deviceId, c.name]));
  return Response.json({ untrusted: true, items: reviewList(db, state as ReviewState).map((r) => itemOf(db, r, names)), settings: settingsView(db) });
}

export async function reviewWrite(ctx: ChatCtx, db: Database, verb: string, body: Record<string, unknown>): Promise<Response> {
  if (verb === "message-settings") return Response.json(changeSettings(db, body));
  const block = verb === "reject-block" || (verb === "reject" && body.block === true);
  const ref = parseReviewId(db, str(body.id)); // a CliError becomes a plain answer in withPeers
  const r = await reviewAct(ctx, db, (block ? "reject-block" : verb) as ReviewVerb, ref, str(body.to));
  return Response.json({ ...r, item: itemOf(db, r.item, new Map(listContacts(db).map((c) => [c.deviceId, c.name]))) });
}
