// The "What's new" data shared by the host, the CLI and the dashboard (no node imports: the web bundle uses it too).

/** A change's kind, shown as a chip: New, Improved, Fixed, Breaking. */
export type NoteCategory = "new" | "improved" | "fixed" | "breaking";

/**
 * One change. `title` is plain text; `body` keeps light markdown (`**bold**`, `` `code` ``, `[text](https://…)`).
 * `links` are jump links into the dashboard (`href` starts with `#/`); `image` is a media name for `/api/whatsnew/media/<name>`.
 */
export interface NoteItem { id: string; category: NoteCategory; title: string; body: string;
  highlight: boolean; links: { label: string; href: string }[]; image?: string }

/** One version's changes. `version` null = Unreleased (installed main work); its `date` is the build date. */
export interface Release { version: string | null; date: string | null; items: NoteItem[] }

/** The notes of one build: its version, when it was built (ISO), and releases newest first (Unreleased first when present). */
export interface ReleaseNotes { version: string; builtAt: string; releases: Release[] }

/** What the owner has seen: up to `version`, plus Unreleased item ids; `toastFor` is the build key the update toast was shown for. */
export interface WhatsnewSeen { version: string | null; unreleasedIds: string[]; toastFor: string | null }

/** GET /api/whatsnew: one page of `releases`; `total` counts all releases, `unread` all unread items (not just this page). */
export interface WhatsnewView extends ReleaseNotes { seen: WhatsnewSeen; unread: number; total: number }

/** The key the update toast remembers: one per build, so a rebuilt main shows it again. */
export const buildKey = (n: Pick<ReleaseNotes, "version" | "builtAt">): string => `${n.version}+${n.builtAt}`;
