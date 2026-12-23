import { CliError } from "../cli.error.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { finishSession, openAsOwner } from "../browser/browser.owner.ts";
import { readSessions, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import { VIDEO_PROFILE } from "../browser/browser.types.ts";
import type { Caller } from "../control/control.caller.ts";
import { SITES, type BreakSite } from "../web/lib/break.window.ts";
import { fail, STATUS } from "./policy.api.ts";

// The owner's one short-video session (owner only; routed and guarded by browser.api.ts):
//   POST /api/browser/video {site}     -> { id, site } (reused while it runs; goes to the site only when it differs)
//   GET  /api/browser/video            -> { id, site } | null
//   POST /api/browser/video/act {act}  -> { ok: true } (pause, play, next, prev)
// It ends through DELETE /api/browser/sessions/:id. Nothing of what he watches is kept (VIDEO_PROFILE, browser.types.ts).

export const VIDEO_PATH = "/api/browser/video";
export const VIDEO_ACT_PATH = "/api/browser/video/act";
/** A phone-shaped page; 500 is the narrowest the live view's resize allows (browser.ops.ts). */
const VIDEO_VIEWPORT = { w: 500, h: 890 } as const;
const BAD_GATEWAY = 502;

const PAUSE_SCRIPT = `document.querySelectorAll("video").forEach((v) => v.pause())`;
// Only the videos on screen: a feed holds several, and playing them all would mix their sound.
const PLAY_SCRIPT = `document.querySelectorAll("video").forEach((v) => { const r = v.getBoundingClientRect(); const mid = r.top + r.height / 2; if (mid >= 0 && mid <= innerHeight) v.play().catch(() => {}); })`;
const ACTS = { pause: ["eval", PAUSE_SCRIPT], play: ["eval", PLAY_SCRIPT], next: ["press", "ArrowDown"], prev: ["press", "ArrowUp"] } as const;

export const isVideoWrite = (path: string) => path === VIDEO_PATH || path === VIDEO_ACT_PATH;

const current = (): StoredSession | undefined => readSessions().find((s) => s.videoSite);
const view = (s: StoredSession) => ({ id: s.id, site: s.videoSite! });

export const videoRead = (): Response => {
  const s = current();
  return Response.json(s ? view(s) : null);
};

/** Runs one step in the video session; the error names the step only, since program output can quote the page. */
async function step(id: string, what: string, argv: readonly string[], deps: BrowserDeps): Promise<void> {
  const r = await deps.run(["--session", id, ...argv]);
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

/** Both POSTs; 400 on a bad body, 404 when there is no video session to act on. */
export async function videoWrite(path: string, body: unknown, caller: Caller, deps: BrowserDeps): Promise<Response> {
  const b = (body ?? {}) as { site?: unknown; act?: unknown };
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
