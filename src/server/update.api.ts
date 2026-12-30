import pkg from "../../package.json" with { type: "json" };
import { loadConfig } from "../config/config.store.ts";
import { keptReady, type PreviousInfo, readPrevious } from "../install/previous.binary.ts";
import { RELEASE_REPO } from "../update/update.config.ts";
import { heldBackOf } from "../update/update.held.ts";
import { releaseNotes } from "../update/update.notes.ts";
import type { HeldBackWhy, ReleaseNote, UpdateOffer } from "../update/update.offer.types.ts";
import { type PreparedView, preparedView } from "../update/update.prepared.ts";
import { updateInstallable } from "../update/update.run.ts";
import { compareVersions, fetchLatestRelease, type LatestRelease, releaseVersion } from "../update/update.service.ts";
import type { ApiModule } from "./api.routes.ts";
import { trim } from "./policy.api.ts";

// GET /api/update: is a newer release published? Read-only (works on a read-only dashboard); installing stays in the native app and the CLI.
// A good answer is cached for an hour, a failed check for a minute (so a dead network is not hit on every page view), and
// concurrent calls share one request. `?fresh=1` asks again, but not more than once a minute.

export const UPDATE_PATH = "/api/update";
const CACHE_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;

/** `latest`/`url` are null when the check failed (`error` says why); `latest` is the raw tag for a prerelease or odd tag, which is never `newer`. */
export interface UpdateView { current: string; latest: string | null; newer: boolean; url: string | null; error?: string }
/** GET /api/update: the check plus whether Update may run here (`why` in words when not). */
export interface UpdateAnswer extends UpdateView { install: { ok: boolean; why?: string }; /** The release downloaded ahead, if any. */ prepared?: PreparedView | null }

/** What the route answers: the check plus the offer (update.offer.types.ts). */
export type OfferAnswer = UpdateAnswer & UpdateOffer;

/** A failed download is only worth saying while automatic updates are on: only then is it tried again. */
async function shownPreparation(): Promise<PreparedView | null> {
  const p = preparedView();
  return p?.state === "failed" && (await loadConfig()).autoUpdate === false ? null : p;
}

/** The one rule for offering a release, and what there is to go back to. */
export function offerOf(view: UpdateView, installable: boolean, heldWhy: HeldBackWhy | null, previous: PreviousInfo | undefined, notes: ReleaseNote[] = []): UpdateOffer {
  const heldBack = view.newer && view.latest && heldWhy ? { version: view.latest, why: heldWhy } : null;
  const earlier = previous && compareVersions(previous.version, view.current) < 0 ? previous : undefined;
  return {
    offer: view.newer && installable && !heldBack,
    heldBack,
    previous: earlier ? { version: earlier.version, ready: keptReady(earlier) } : null,
    notes: view.newer ? notes : [],
  };
}

async function answer(fresh: boolean): Promise<OfferAnswer> {
  const view = await updateView(fresh);
  const install = await updateInstallable();
  const offer = offerOf(view, install.ok, view.newer && view.latest ? heldBackOf(view.latest) : null, await readPrevious(), notesOf.get(view));
  return { ...view, install, prepared: await shownPreparation(), ...offer };
}

let cached: { at: number; view: UpdateView } | undefined;
let inflight: Promise<UpdateView> | undefined;
/** The release's notes, read by the same check as its view. */
const notesOf = new WeakMap<UpdateView, ReleaseNote[]>();

async function check(fetchRelease: () => Promise<LatestRelease>, now: number): Promise<UpdateView> {
  const current = pkg.version;
  let view: UpdateView;
  try {
    const { tag, body } = await fetchRelease();
    const latest = releaseVersion(tag);
    view = { current, latest: latest ?? tag, newer: latest !== undefined && compareVersions(latest, current) > 0, url: `https://github.com/${RELEASE_REPO}/releases/tag/${encodeURIComponent(tag)}` };
    notesOf.set(view, releaseNotes(body));
  } catch (err) {
    view = { current, latest: null, newer: false, url: null, error: `could not check for updates: ${(err as Error).message}` };
  }
  cached = { at: now, view };
  return view;
}

/** The check, from the cache while it is fresh; `fetchRelease` and `now` are for tests. */
export function updateView(fresh = false, fetchRelease: () => Promise<LatestRelease> = fetchLatestRelease, now = Date.now()): Promise<UpdateView> {
  if (inflight) return inflight;
  if (cached) {
    const age = now - cached.at;
    const ttl = cached.view.error ? RETRY_MS : CACHE_MS;
    if (age < ttl && !(fresh && age >= RETRY_MS)) return Promise.resolve(cached.view);
  }
  inflight = check(fetchRelease, now).finally(() => { inflight = undefined; });
  return inflight;
}

/** Forgets the cached answer (tests). */
export const clearUpdateCache = (): void => { cached = undefined; inflight = undefined; };

export const updateModule: ApiModule = {
  matches: (p) => trim(p) === UPDATE_PATH,
  isWrite: () => false,
  // install: whether the Update button may run here now (a source run, the app's own copy or sleep mode say why not); never cached.
  read: async (_db, url) => Response.json(await answer(url.searchParams.get("fresh") === "1"), { headers: { "Cache-Control": "no-store" } }),
  write: async () => Response.json({ error: "method not allowed" }, { status: 405 }),
};
