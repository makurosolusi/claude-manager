import type { Database } from "bun:sqlite";
import { MAX_BODY_BYTES, STOP_RETRY_AFTER_S, type Config } from "./config.ts";
import { fail, intParam, json, readCapped } from "./http.ts";
import { getIntake, hashValue, type IpSource } from "./intake.ts";
import { peerIp } from "./peers.ip.ts";
import { authenticate, createReplayGuard, DEVICE_ID_RE, getDevice, registerDevice, type PeerDevice } from "./peers.auth.ts";
import { acceptInvite, createInvite } from "./peers.invite.route.ts";
import { ackMessages, badMessage, enqueue, fetchInbox, type SendResult } from "./peers.queue.ts";
import { addBlock, areLinked, listBlocks, listLinks, removeBlock, removeLink } from "./peers.store.ts";
import { createDailyCounter } from "./peers.totals.ts";
import { createWaiters } from "./peers.wait.ts";
import { createRateLimiter } from "./rate.limit.ts";

// The peer relay under /v1/peers/*: an encrypted mailbox between linked devices. It sees ciphertext and routing only.

const ENVELOPE_SLACK_BYTES = 512;
const SECOND_MS = 1000;
const SECONDS_PER_DAY = 86_400;
/** Retry-After for a refused long-poll: a held wait lasts at most the wait cap, so a few seconds is enough. */
const WAIT_BUSY_RETRY_MS = 5000;
const retry = (ms: number) => ({ "retry-after": String(Math.max(Math.ceil(ms / SECOND_MS), 1)) });

export interface PeersCtx {
  cfg: Config;
  db: Database;
  guard: ReturnType<typeof createReplayGuard>;
  waiters: ReturnType<typeof createWaiters>;
  /** Messages sent per device. */
  sends: ReturnType<typeof createRateLimiter>;
  /** Registrations per address. */
  registers: ReturnType<typeof createRateLimiter>;
  /** Failed invite accepts per address. */
  acceptFails: ReturnType<typeof createRateLimiter>;
}

/** Builds the relay handler: `(req, segments after /v1/peers, server) => Response`. */
export function createPeersRoute(cfg: Config, db: Database) {
  const lim = cfg.relay;
  const ctx: PeersCtx = {
    cfg,
    db,
    guard: createReplayGuard(lim.skewMs * 2, lim.replayPerDeviceMax, lim.replayGlobalMax),
    waiters: createWaiters(),
    sends: createRateLimiter(lim.sendPerHour),
    registers: createRateLimiter(lim.registerPerIpPerHour),
    acceptFails: createRateLimiter(lim.acceptFailPerIpPerHour),
  };

  const daily = createDailyCounter(lim.senderPerDayMax);

  async function send(me: PeerDevice, body: string): Promise<Response> {
    let input: { messages?: unknown };
    try { input = JSON.parse(body) as { messages?: unknown }; } catch { return fail(400, "body must be valid JSON"); }
    const list = input?.messages;
    if (!Array.isArray(list) || list.length < 1 || list.length > lim.sendBatchMax) return fail(400, `messages must be a list of 1-${lim.sendBatchMax}`);
    if (ctx.sends.retryAfterMs(me.id) > 0) return fail(429, `rate limit: ${lim.sendPerHour} messages per hour`, "rate-limited", undefined, retry(ctx.sends.retryAfterMs(me.id)));
    if (!daily.hit(me.id, list.length)) return fail(429, `at most ${lim.senderPerDayMax} messages per day`, "daily-quota", undefined, retry(SECONDS_PER_DAY * SECOND_MS));
    const results: SendResult[] = list.map((m: { to?: unknown; id?: unknown }) => {
      const id = typeof m?.id === "string" ? m.id : "";
      const to = typeof m?.to === "string" ? m.to : "";
      const err = badMessage(m, m?.to, lim);
      if (err) return { id, to, ok: false, error: err };
      if (!ctx.sends.allow(me.id)) return { id, to, ok: false, error: "rate-limited" };
      const r = enqueue(db, me.id, to, m as { id: string; v: number; n: string; ct: string }, lim);
      if (!r.ok) return { id, to, ok: false, error: r.error };
      if (r.stored) ctx.waiters.wake(to);
      return { id, to, ok: true };
    });
    // A sender at its queued quota is refused alone (429); other devices are unaffected.
    return json(results.every((r) => !r.ok && r.error === "sender-quota") ? 429 : 200, { results });
  }

  async function inbox(me: PeerDevice, req: Request, query: URLSearchParams): Promise<Response> {
    const asked = intParam(query.get("wait") ?? undefined);
    if (asked === null) return fail(400, "wait must be a non-negative integer (seconds)");
    const wait = Math.min(asked ?? 0, lim.waitMaxS);
    let messages = fetchInbox(db, me.id, lim);
    if (messages.length === 0 && wait > 0) {
      if (ctx.waiters.count(me.id) >= lim.waitsPerDeviceMax || ctx.waiters.total() >= lim.waitsGlobalMax) return fail(429, "too many open waits", "too-many-waits", undefined, retry(WAIT_BUSY_RETRY_MS));
      await ctx.waiters.wait(me.id, wait * SECOND_MS, req.signal);
      messages = fetchInbox(db, me.id, lim);
    }
    return json(200, { messages });
  }

  /** Dispatches by method and path after the signature check. */
  async function signed(me: PeerDevice, req: Request, seg: string[], body: string, ipKey: string): Promise<Response> {
    const url = new URL(req.url);
    const [head, id] = seg;
    const m = req.method;
    if (head === "messages" && m === "POST" && !id) return send(me, body);
    if (head === "inbox" && m === "GET" && !id) return inbox(me, req, url.searchParams);
    if (head === "ack" && m === "POST" && !id) {
      let seqs: unknown;
      try { seqs = (JSON.parse(body) as { seqs?: unknown }).seqs; } catch { return fail(400, "body must be valid JSON"); }
      if (!Array.isArray(seqs) || seqs.length > lim.inboxBatchMax || !seqs.every((s) => Number.isInteger(s))) return fail(400, `seqs must be a list of up to ${lim.inboxBatchMax} integers`);
      return json(200, { acked: ackMessages(db, me.id, seqs as number[]) });
    }
    if (head === "links" && m === "GET" && !id) return json(200, { links: listLinks(db, me.id) });
    if (head === "links" && m === "DELETE" && id && DEVICE_ID_RE.test(id)) return removeLink(db, me.id, id) ? json(200, { ok: true }) : fail(404, "not linked", "not-linked");
    if (head === "blocks" && m === "GET" && !id) {
      const after = url.searchParams.get("after") ?? "";
      if (after && !DEVICE_ID_RE.test(after)) return fail(400, "after must be a device id");
      const blocked = listBlocks(db, me.id, after, lim.blocksPage);
      return json(200, { blocked, next: blocked.length === lim.blocksPage ? blocked[blocked.length - 1] : null });
    }
    if (head === "blocks" && (m === "POST" || m === "DELETE") && id && DEVICE_ID_RE.test(id)) {
      if (m === "POST") {
        if (id === me.id) return fail(400, "cannot block yourself");
        return addBlock(db, me.id, id, lim.blocksMax) ? json(200, { ok: true }) : fail(429, `at most ${lim.blocksMax} blocks`, "too-many-blocks");
      }
      return removeBlock(db, me.id, id) ? json(200, { ok: true }) : fail(404, "not blocked", "not-found");
    }
    // The directory: a device's card, only for itself or a linked device. Anyone else gets the same 404 as an unknown id.
    if (head === "devices" && m === "GET" && id && DEVICE_ID_RE.test(id)) {
      const d = id === me.id || areLinked(db, me.id, id) ? getDevice(db, id) : null;
      return d ? json(200, { id: d.id, name: d.name, signPub: d.signPub, boxPub: d.boxPub, boxSig: d.boxSig, lastSeen: d.lastSeen }) : fail(404, "not found", "not-found");
    }
    if (head === "invites" && m === "POST" && !id) return createInvite(ctx, me, body);
    if (head === "invites" && m === "POST" && id === "accept") return acceptInvite(ctx, me, body, ipKey);
    return fail(404, "not found");
  }

  return async (req: Request, seg: string[], server?: IpSource | null): Promise<Response> => {
    const intake = getIntake(db);
    if (intake.state === "stopped") return fail(503, intake.message || "the feedback inbox is stopped", "stopped", undefined, retry(STOP_RETRY_AFTER_S * SECOND_MS));
    const cap = seg[0] === "messages" ? lim.sendBatchMax * (lim.messageMaxBytes + ENVELOPE_SLACK_BYTES) : MAX_BODY_BYTES;
    const body = await readCapped(req, cap);
    if (body === null) return fail(413, "body too large", "too-large");
    const ipKey = hashValue(db, peerIp(req, server, cfg));
    if (seg[0] === "register" && seg.length === 1 && req.method === "POST") {
      if (!ctx.registers.allow(ipKey)) return fail(429, `rate limit: ${lim.registerPerIpPerHour} registrations per hour`, "rate-limited", undefined, retry(ctx.registers.retryAfterMs(ipKey)));
      return registerDevice(req, body, cfg, db, ctx.guard);
    }
    const me = await authenticate(req, body, cfg, db, ctx.guard);
    if (me instanceof Response) return me;
    return signed(me, req, seg, body, ipKey);
  };
}
