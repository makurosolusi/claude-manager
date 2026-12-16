import type { Database } from "bun:sqlite";
import { identify } from "./auth.ts";
import { MAX_BODY_BYTES, PAUSE_RETRY_AFTER_S, STOP_RETRY_AFTER_S, type Config } from "./config.ts";
import { fail, json, readCapped } from "./http.ts";
import { getIntake, hashValue, hitBlock, ipOf, isPaused, secondsToMidnight, storedToday, type IpSource } from "./intake.ts";
import { addFeedback, findByClientId, type Sender } from "./items.store.ts";
import type { createRateLimiter } from "./rate.limit.ts";
import { parseNewFeedback } from "./validate.ts";

/** The id the next stored item would get: plausible, and leads nowhere. */
const nextId = (db: Database): number => (db.query("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM feedback").get() as { n: number }).n;
const retry =(s: number) => ({ "retry-after": String(Math.max(Math.ceil(s), 1)) });

/** POST /v1/feedback: open to everyone; a legacy device token only fills the machine name. */
export async function submit(req: Request, cfg: Config, db: Database, limiter: ReturnType<typeof createRateLimiter>, server?: IpSource | null): Promise<Response> {
  const intake = getIntake(db);
  if (intake.state === "stopped") return fail(503, intake.message || "the feedback inbox is stopped", "stopped", undefined, retry(STOP_RETRY_AFTER_S));
  // An address already over its limit is turned away before the body is read, so a flood of uploads is not buffered.
  // The hit itself is recorded after the retry check below: a retry of an accepted post stays free.
  const ipHash = hashValue(db, ipOf(req, server));
  const tooMany = () => fail(429, `rate limit: ${cfg.limits.perIpPerHour} per hour`, "rate-limited", undefined, retry(limiter.retryAfterMs(ipHash) / 1000));
  if (limiter.retryAfterMs(ipHash) > 0) return tooMany();
  const text = await readCapped(req, MAX_BODY_BYTES);
  if (text === null) return fail(413, "body too large", "too-large");
  let input: unknown;
  try { input = JSON.parse(text); } catch { return fail(400, "body must be valid JSON"); }
  const parsed = parseNewFeedback(input);
  if (!parsed.ok) return fail(400, parsed.error);
  const f = parsed.value;

  // A bad or unknown Authorization header is ignored: submit never answers 401.
  const who = identify(req.headers.get("authorization"), cfg, db);
  const device = who?.role === "device" ? who.name : null;
  const sender: Sender = {
    machine: f.machine || device || "",
    senderHash: f.sender ? hashValue(db, f.sender) : "",
    ipHash,
    scope: "",
  };
  // Retries are scoped to the legacy device name, else to the sender id, else to the address.
  sender.scope = device ?? (sender.senderHash ? `s:${sender.senderHash}` : `ip:${sender.ipHash}`);

  // A retry of an accepted post is free: it neither counts again nor uses the limits.
  const again = findByClientId(db, sender.scope, f.clientId);
  if (again) return json(200, again);
  if (!limiter.allow(ipHash)) return tooMany();
  // Blocked senders get a success answer so they learn nothing; nothing is stored.
  // Same status and shape as an accept, with the next id, so the sender cannot tell.
  if (hitBlock(db, { sender: sender.senderHash, ip: sender.ipHash, project: f.project })) return json(200, { id: nextId(db), duplicate: false });
  if (isPaused(intake, f.project)) return fail(503, intake.message || "feedback is paused, try again later", "paused", undefined, retry(PAUSE_RETRY_AFTER_S));
  if (storedToday(db) >= cfg.limits.dailyCap) return fail(503, "the inbox is full for today, try again tomorrow", "full", undefined, retry(secondsToMidnight()));
  return json(200, addFeedback(db, f, sender));
}
