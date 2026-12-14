import { compareVersions } from "../update/version.compare.ts";
import type { Release, ReleaseNotes, WhatsnewSeen, WhatsnewView } from "./whatsnew.types.ts";

// The paged view GET /api/whatsnew answers, and the release filter the CLI uses.

/** Releases per page when the caller names none. */
export const DEFAULT_PAGE = 10;
/** Largest page. */
export const MAX_PAGE = 50;
/** Smallest page: Unreleased and the newest release always share the first page. */
export const MIN_PAGE = 2;

/** Items the owner has not seen: in releases newer than `seen.version`, plus Unreleased items not in `seen.unreleasedIds`. */
export function unreadCount(releases: Release[], seen: WhatsnewSeen): number {
  const ids = new Set(seen.unreleasedIds);
  return releases.reduce((n, r) => {
    if (r.version === null) return n + r.items.filter((i) => !ids.has(i.id)).length;
    return seen.version === null || compareVersions(r.version, seen.version) > 0 ? n + r.items.length : n;
  }, 0);
}

/** One page of the notes (`limit` clamped to MIN_PAGE..MAX_PAGE) with the seen state and the totals. */
export function whatsnewView(notes: ReleaseNotes, seen: WhatsnewSeen, offset = 0, limit = DEFAULT_PAGE): WhatsnewView {
  const size = Math.min(MAX_PAGE, Math.max(MIN_PAGE, limit));
  return {
    ...notes,
    releases: notes.releases.slice(offset, offset + size),
    seen, unread: unreadCount(notes.releases, seen), total: notes.releases.length,
  };
}

/** Unreleased plus the releases newer than `since`; without `since`, Unreleased plus the latest release. `since` must be x.y.z. */
export function releasesSince(releases: Release[], since?: string): Release[] {
  const unreleased = releases.filter((r) => r.version === null);
  const released = releases.filter((r) => r.version !== null);
  if (since === undefined) return [...unreleased, ...released.slice(0, 1)];
  return [...unreleased, ...released.filter((r) => compareVersions(r.version!, since) > 0)];
}
