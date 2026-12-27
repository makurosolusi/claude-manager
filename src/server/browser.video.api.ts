import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { completeOffer } from "../browser/video.stream.offer.ts";
import { answerScript, senderScript } from "../browser/video.stream.ts";
import { CliError } from "../cli.error.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { openPage } from "../browser/browser.goto.ts";
import { finishSession, openAsOwner } from "../browser/browser.owner.ts";
import { readSessions, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import { VIDEO_PROFILE } from "../browser/browser.types.ts";
import type { Caller } from "../control/control.caller.ts";
import { SITES, type BreakSite } from "../web/lib/break.site.ts";
import { cleanBody, STATS_PATH } from "../web/lib/video.stats.ts";
import { fail, STATUS } from "./policy.api.ts";
import { appendVideoStats } from "./video.stats.ts";

// The owner's one short-video session (owner only; routed and guarded by browser.api.ts):
//   POST /api/browser/video {site}     -> { id, site } (reused while it runs; goes to the site only when it differs)
//   GET  /api/browser/video            -> { id, site } | null
//   POST /api/browser/video/act {act}  -> { ok: true } (pause, play, next, prev)
//   POST /api/browser/video/stream {}  -> { offer, key } (smooth picture and sound, video.stream.ts)
//   POST /api/browser/video/stream/answer {key, answer}  -> { ok: true }; 409 when that stream is gone
//   POST /api/browser/video/stats {windows?, summary?}  -> { ok: true }; how the stream played (video.stats.ts)
// It ends through DELETE /api/browser/sessions/:id. Nothing of what he watches is kept (VIDEO_PROFILE, browser.types.ts).

export const VIDEO_PATH = "/api/browser/video";
export const VIDEO_ACT_PATH = "/api/browser/video/act";
export const VIDEO_STREAM_PATH = "/api/browser/video/stream";
export const VIDEO_ANSWER_PATH = "/api/browser/video/stream/answer";
/** Twelve windows and a summary are well under this. */
export const STATS_BODY_MAX = 16 * 1024;
/** A description of one video, one sound and one data channel is a few thousand characters. */
export const SDP_MAX_CHARS = 32_000;
/** A phone-shaped page; 500 is the narrowest the live view's resize allows (browser.ops.ts). */
const VIDEO_VIEWPORT = { w: 500, h: 890 } as const;
const BAD_GATEWAY = 502;

const PAUSE_SCRIPT = `document.querySelectorAll("video").forEach((v) => v.pause())`;
// Only the videos on screen: a feed holds several, and playing them all would mix their sound.
const PLAY_SCRIPT = `document.querySelectorAll("video").forEach((v) => { const r = v.getBoundingClientRect(); const mid = r.top + r.height / 2; if (mid >= 0 && mid <= innerHeight) v.play().catch(() => {}); })`;
const ACTS = { pause: ["eval", PAUSE_SCRIPT], play: ["eval", PLAY_SCRIPT], next: ["press", "ArrowDown"], prev: ["press", "ArrowUp"] } as const;

const VIDEO_WRITES: readonly string[] = [VIDEO_PATH, VIDEO_ACT_PATH, VIDEO_STREAM_PATH, VIDEO_ANSWER_PATH, STATS_PATH];
export const isVideoWrite = (path: string) => VIDEO_WRITES.includes(path);

const current = (): StoredSession | undefined => readSessions().find((s) => s.videoSite);
const view = (s: StoredSession) => ({ id: s.id, site: s.videoSite! });

export const videoRead = (): Response => {
  const s = current();
  return Response.json(s ? view(s) : null);
};

/** Runs one step in the video session; the error names the step only, since program output can quote the page. */
async function step(id: string, what: string, argv: readonly string[], deps: BrowserDeps): Promise<void> {
  const call = ["--session", id, ...argv];
  const r = argv[0] === "open" ? await openPage(deps, call) : await deps.run(call);
  if (r.code !== 0) throw new CliError(`could not ${what} in the video browser ${id} (exit ${r.code})`);
}

const touch = (id: string, deps: BrowserDeps, patch: Partial<StoredSession> = {}) =>
  updateSession(id, (s) => void Object.assign(s, patch, { lastBeat: deps.now() }));

async function startOrReuse(site: BreakSite, caller: Caller, deps: BrowserDeps): Promise<{ id: string; site: BreakSite }> {
  let s = current();
  // A browser that died and is not reaped yet is replaced, not handed to the page.
  if (s && s.daemonPid !== null && !deps.pidAlive(s.daemonPid)) {
    await finishSession(s.id, caller, deps);
    s = undefined;
  }
  if (s) {
    if (s.videoSite !== site) await step(s.id, `open ${SITES[site].name}`, ["open", SITES[site].url], deps);
    touch(s.id, deps, { videoSite: site });
    return { id: s.id, site };
  }
  const rec = await openAsOwner({ profile: VIDEO_PROFILE, url: SITES[site].url, videoSite: site }, caller, deps);
  try {
    await step(rec.id, "set the page size", ["set", "viewport", String(VIDEO_VIEWPORT.w), String(VIDEO_VIEWPORT.h)], deps);
  } catch (err) {
    await finishSession(rec.id, caller, deps); // a half-started session would be reused at the wrong size
    throw err;
  }
  return { id: rec.id, site };
}

// One start or switch at a time, so two calls at once give one session.
let queue: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {}); // the caller gets the error from `next`; the queue only orders
  return next;
};

/**
 * Runs a stream script in the video page and returns its value. It goes over stdin so the connection's description is
 * never on a command line; the error names the step only, since program output can quote the page.
 */
async function pageValue(id: string, what: string, script: string, deps: BrowserDeps): Promise<unknown> {
  const r = await deps.run(["--session", id, "--json", "eval", "--stdin"], script);
  if (r.code !== 0) throw new CliError(`could not ${what} in the video browser ${id} (exit ${r.code})`);
  try {
    return (JSON.parse(r.out) as { data?: { result?: unknown } }).data?.result;
  } catch {
    throw new CliError(`could not ${what} in the video browser ${id}: its answer is not JSON`);
  }
}

const isSdp = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= SDP_MAX_CHARS;

/** The two stream POSTs: the offer is completed for other devices (video.stream.offer.ts); no sdp is logged or kept. */
async function stream(path: string, b: { key?: unknown; answer?: unknown }, deps: BrowserDeps): Promise<Response> {
  const answer = (b.answer ?? {}) as { type?: unknown; sdp?: unknown };
  const answering = path === VIDEO_ANSWER_PATH;
  if (answering && (typeof b.key !== "string" || answer.type !== "answer" || !isSdp(answer.sdp))) return fail(STATUS.badRequest, `key and answer: {type: "answer", sdp up to ${SDP_MAX_CHARS} characters}`);
  const s = current();
  if (!s) return fail(STATUS.notFound, "no video browser is open");
  try {
    if (answering) {
      const done = await pageValue(s.id, "connect the stream", answerScript(b.key as string, answer.sdp as string), deps);
      if (done !== true) return fail(STATUS.conflict, "that stream is gone; ask for a new one");
      touch(s.id, deps);
      return Response.json({ ok: true });
    }
    const key = randomUUID();
    const offer = (await pageValue(s.id, "start the stream", senderScript(key), deps)) as { type?: unknown; sdp?: unknown } | null;
    if (offer?.type !== "offer" || !isSdp(offer.sdp)) return fail(BAD_GATEWAY, `the video browser ${s.id} gave no usable offer`);
    touch(s.id, deps);
    return Response.json({ offer: { type: "offer", sdp: completeOffer(offer.sdp, networkInterfaces()) }, key });
  } catch (err) {
    return fail(BAD_GATEWAY, (err as Error).message);
  }
}

/** Writes one post of lag numbers down. It does not count as use of the session. */
function stats(body: unknown, deps: BrowserDeps): Response {
  const clean = cleanBody(body);
  if (!clean) return fail(STATUS.badRequest, "windows or summary: numbers as the dashboard sends them");
  if (!current()) return fail(STATUS.notFound, "no video browser is open");
  try {
    appendVideoStats(clean, deps.now());
  } catch (err) {
    console.warn(`video stats: could not write a line: ${(err as Error).message}`);
  }
  return Response.json({ ok: true });
}

/** All the POSTs; 400 on a bad body, 404 when there is no video session to act on. */
export async function videoWrite(path: string, body: unknown, caller: Caller, deps: BrowserDeps): Promise<Response> {
  const b = (body ?? {}) as { site?: unknown; act?: unknown; key?: unknown; answer?: unknown };
  if (path === STATS_PATH) return stats(body, deps);
  if (path === VIDEO_STREAM_PATH || path === VIDEO_ANSWER_PATH) return oneAtATime(() => stream(path, b, deps));
  if (path === VIDEO_PATH) {
    const site = b.site;
    if (typeof site !== "string" || !Object.hasOwn(SITES, site)) return fail(STATUS.badRequest, `site: one of ${Object.keys(SITES).join(", ")}`);
    return Response.json(await oneAtATime(() => startOrReuse(site as BreakSite, caller, deps)));
  }
  const act = b.act;
  if (typeof act !== "string" || !Object.hasOwn(ACTS, act)) return fail(STATUS.badRequest, `act: one of ${Object.keys(ACTS).join(", ")}`);
  const s = current();
  if (!s) return fail(STATUS.notFound, "no video browser is open");
  try {
    await step(s.id, act, ACTS[act as keyof typeof ACTS], deps);
  } catch (err) {
    return fail(BAD_GATEWAY, (err as Error).message);
  }
  touch(s.id, deps);
  return Response.json({ ok: true });
}
