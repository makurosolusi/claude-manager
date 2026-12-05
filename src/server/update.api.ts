import pkg from "../../package.json" with { type: "json" };
import { RELEASE_REPO } from "../update/update.config.ts";
import { compareVersions, fetchLatestRelease, type LatestRelease, releaseVersion } from "../update/update.service.ts";
import type { ApiModule } from "./api.routes.ts";
import { trim } from "./policy.api.ts";

// GET /api/update: is a newer release published? Read-only (works on a read-only dashboard); installing stays in the native app and the CLI.
// The answer is cached for an hour (`?fresh=1` asks again); a failed check is never cached.

export const UPDATE_PATH = "/api/update";
const CACHE_MS = 60 * 60 * 1000;

/** `latest`/`url` are null when the check failed (`error` says why); `latest` is the raw tag for a prerelease or odd tag, which is never `newer`. */
export interface UpdateView { current: string; latest: string | null; newer: boolean; url: string | null; error?: string }

let cached: { at: number; view: UpdateView } | undefined;

/** The check, from the cache while it is fresh; `fetchRelease` and `now` are for tests. */
export async function updateView(fresh = false, fetchRelease: () => Promise<LatestRelease> = fetchLatestRelease, now = Date.now()): Promise<UpdateView> {
  if (!fresh && cached && now - cached.at < CACHE_MS) return cached.view;
  const current = pkg.version;
  try {
    const { tag } = await fetchRelease();
    const latest = releaseVersion(tag);
    const view: UpdateView = { current, latest: latest ?? tag, newer: latest !== undefined && compareVersions(latest, current) > 0, url: `https://github.com/${RELEASE_REPO}/releases/tag/${encodeURIComponent(tag)}` };
    cached = { at: now, view };
    return view;
  } catch (err) {
    return { current, latest: null, newer: false, url: null, error: `could not check for updates: ${(err as Error).message}` };
  }
}

/** Forgets the cached answer (tests). */
export const clearUpdateCache = (): void => { cached = undefined; };

export const updateModule: ApiModule = {
  matches: (p) => trim(p) === UPDATE_PATH,
  isWrite: () => false,
  read: async (_db, url) => Response.json(await updateView(url.searchParams.get("fresh") === "1"), { headers: { "Cache-Control": "no-store" } }),
  write: async () => Response.json({ error: "method not allowed" }, { status: 405 }),
};
