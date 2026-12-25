import type { ArchiveResult, ArchivedReason } from "../../server/dashboard.types.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { fmtInt, plural } from "./format.ts";
import { words } from "../../lang/lang.ts";

export const ARCHIVE_PATH = "/api/sessions/archive";
export const FORGET_PATH = "/api/sessions/forget";
/** Archive and forget are write-guarded but not versioned; sendJson always sends an If-Match header, so it gets an empty one the server ignores. */
const NO_ETAG = "";
/** How many ids a failure message names before it says "and N more". */
const LISTED_IDS = 5;
const SHORT_ID_LEN = 8;
/** Phrase of the server's 409 for an empty session still in its idle window (sessions.archive.repository StillActiveError). */
const STILL_STARTING = "may still be starting";

export type CheckState = "all" | "some" | "none";
export type ArchiveOp = "archive" | "unarchive";

/** Whether all, some or none of `ids` are selected. */
export function checkState(ids: readonly string[], selected: ReadonlySet<string>): CheckState {
  const n = ids.reduce((a, id) => a + (selected.has(id) ? 1 : 0), 0);
  return n === 0 ? "none" : n === ids.length ? "all" : "some";
}

/** Selection after checking `ids` (or unchecking them when they are all selected, unless `on` says otherwise). */
export function toggleIds(selected: ReadonlySet<string>, ids: readonly string[], on = checkState(ids, selected) !== "all"): Set<string> {
  const next = new Set(selected);
  for (const id of ids) if (on) next.add(id); else next.delete(id);
  return next;
}

/** Shift-click: every id of `order` between `from` and `to` (inclusive, either direction) set to `on`; a missing end falls back to `to` alone. */
export function rangeIds(selected: ReadonlySet<string>, order: readonly string[], from: string | null, to: string, on: boolean): Set<string> {
  const a = from === null ? -1 : order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return toggleIds(selected, [to], on);
  return toggleIds(selected, order.slice(Math.min(a, b), Math.max(a, b) + 1), on);
}

/** The selected ids that are on screen, in screen order: bulk actions never touch rows the user cannot see. */
export const shownIds = (selected: ReadonlySet<string>, order: readonly string[]): string[] => order.filter((id) => selected.has(id));

/** PUT archive: hides `ids` (reversible). */
export const archiveSessions = (ids: readonly string[]): Promise<ArchiveResult> => sendJson("PUT", ARCHIVE_PATH, { archive: ids }, NO_ETAG);
/** PUT unarchive: shows `ids` again. */
export const unarchiveSessions = (ids: readonly string[]): Promise<ArchiveResult> => sendJson("PUT", ARCHIVE_PATH, { unarchive: ids }, NO_ETAG);
/** POST forget: permanently deletes archived `ids` from claude-manager's database. */
export const forgetSessions = (ids: readonly string[]): Promise<{ forgotten: number }> => sendJson("POST", FORGET_PATH, { ids, confirm: true }, NO_ETAG);

const SAY = words(
  {
    Archived: (n: number) => `Archived ${plural(n, "session")}.`, Unarchived: (n: number) => `Unarchived ${plural(n, "session")}.`, Deleted: (n: number) => `Deleted ${plural(n, "session")}.`,
    manual: "Archived", empty: "Empty", emptyStays: "Empty sessions stay archived while 'Archive empty sessions automatically' is on",
    keptEmpty: (n: number) => ` ${plural(n, "empty session")} stayed archived ('Archive empty sessions automatically' is on).`,
    more: (n: number) => ` and ${n} more`,
    stillActive: (n: number, ids: string) => `Nothing was deleted: ${plural(n, "empty session")} (${ids}) ${n === 1 ? "was" : "were"} active in the last few minutes and may still be starting. Try again once ${n === 1 ? "it's" : "they're"} idle.`,
    notArchived: (n: number, ids: string) => `Nothing was deleted: ${plural(n, "selected session")} ${n === 1 ? "isn't" : "aren't"} archived (${ids}). Archive them first.`,
    changed: "This setting changed elsewhere, so the page was reloaded. Try again.",
  },
  {
    Archived: (n) => `${fmtInt(n)} session diarsipkan.`, Unarchived: (n) => `${fmtInt(n)} session dikeluarkan dari arsip.`, Deleted: (n) => `${fmtInt(n)} session dihapus.`,
    manual: "Diarsipkan", empty: "Kosong", emptyStays: "Session kosong tetap di arsip selama 'Archive empty sessions automatically' aktif",
    keptEmpty: (n) => ` ${fmtInt(n)} session kosong tetap di arsip ('Archive empty sessions automatically' aktif).`,
    more: (n) => ` dan ${n} lagi`,
    stillActive: (n, ids) => `Tidak ada yang dihapus: ${fmtInt(n)} session kosong (${ids}) aktif dalam beberapa menit terakhir dan mungkin masih dimulai. Coba lagi setelah diam.`,
    notArchived: (n, ids) => `Tidak ada yang dihapus: ${fmtInt(n)} session terpilih belum diarsipkan (${ids}). Arsipkan dulu.`,
    changed: "Pengaturan ini berubah di tempat lain, jadi halaman dimuat ulang. Coba lagi.",
  },
);

/** "Archived 3 sessions." / "Unarchived 1 session." / "Deleted 2 sessions." */
export const archiveDoneText = (verb: "Archived" | "Unarchived" | "Deleted", n: number): string => SAY()[verb](n);

/** Reason shown on a row of the archived view. */
export const REASON_LABEL: Record<ArchivedReason, string> = { get manual() { return SAY().manual; }, get empty() { return SAY().empty; } };

/** Why Unarchive skips empty rows: the server keeps them archived while the empty rule is on. */
export const emptyStaysArchived = (): string => SAY().emptyStays;

/** Picked ids split for Unarchive: `manual` ones are sent; `empty` counts those the empty rule keeps archived (unarchiving them does nothing). */
export function splitUnarchive(ids: readonly string[], reasonOf: (id: string) => ArchivedReason | null | undefined): { manual: string[]; empty: number } {
  const manual = ids.filter((id) => reasonOf(id) !== "empty");
  return { manual, empty: ids.length - manual.length };
}

/** "Unarchived 2 sessions." plus, when some picked rows were empty, how many stayed archived and why. */
export const unarchiveDoneText = (n: number, keptEmpty: number): string =>
  archiveDoneText("Unarchived", n) + (keptEmpty ? SAY().keptEmpty(keptEmpty) : "");

/** A failed write as the page shows it. `notArchived` = ids a 409 refused; `reload` = settings changed elsewhere (412). */
export interface ArchiveFailure { text: string; notArchived: string[]; reload: boolean }

const listIds = (ids: readonly string[]) => ids.slice(0, LISTED_IDS).map((id) => id.slice(0, SHORT_ID_LEN)).join(", ") + (ids.length > LISTED_IDS ? SAY().more(ids.length - LISTED_IDS) : "");

/** Maps a failed write to text. A forget 409 names the `sent` ids the server refused (its message lists them); nothing was deleted. */
export function archiveFailure(err: unknown, sent: readonly string[] = []): ArchiveFailure {
  if (!(err instanceof ApiWriteError)) return { text: err instanceof Error ? err.message : String(err), notArchived: [], reload: false };
  if (err.status === 409 && err.serverMessage.includes(STILL_STARTING)) {
    const active = sent.filter((id) => err.serverMessage.includes(id));
    return { text: SAY().stillActive(active.length, listIds(active)), notArchived: active, reload: false };
  }
  if (err.status === 409) {
    const notArchived = sent.filter((id) => err.serverMessage.includes(id));
    return { text: SAY().notArchived(notArchived.length, listIds(notArchived)), notArchived, reload: false };
  }
  if (err.status === 412) return { text: SAY().changed, notArchived: [], reload: true };
  return { text: err.serverMessage, notArchived: [], reload: false };
}
