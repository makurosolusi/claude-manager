import { currentLang, words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";
import { forget } from "./managers.client.ts";
import { apiJson, FilesError } from "./workspace.files.ts";
import { ChatActionError, nameOf, stopThen, type ChatPick } from "./workspace.recents.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

// Client of /api/workspace/chats/*: Delete for good, "Archive older chats…", and why a chat cannot be deleted.

const BASE = "/api/workspace/chats";
const SAY = words(
  {
    forGood: "You can undo this for a few seconds. After that a deleted chat cannot come back.",
    preview: (names: string, rest: number) => `${names}${rest > 0 ? ` and ${rest} more` : ""}`,
    needsYou: "It is waiting for you. Answer or stop it first.",
    deleted: (n: number) => `Deleted ${n} chat${n === 1 ? "" : "s"}.`, noneDeleted: "Nothing was deleted.", nothing: "Nothing to delete.",
    kept: (names: string, rest: number) => ` Kept: ${names}${rest > 0 ? ` and ${rest} more` : ""}.`, moreLeft: " More are left; run it again.",
    notStopped: (verb: "archive" | "delete") => `a chat could not be stopped, so nothing was ${verb}d.`, noAnswer: "the dashboard did not answer.", notFinished: "the dashboard did not finish it.",
    stopped: (names: string) => ` Already stopped: ${names}.`, checkRunning: "Check that it is running, then try again.", tryAgain: "Try again; if it keeps failing, Logs has the details.",
    summary: (open: number, past: number) => `${[open && `${open} open chat${open === 1 ? "" : "s"} (stopped first)`, past && `${past} earlier chat${past === 1 ? "" : "s"}`].filter(Boolean).join(" and ")}.`,
  },
  {
    forGood: "Anda bisa membatalkannya selama beberapa detik. Setelah itu chat yang dihapus tidak bisa kembali.",
    preview: (names, rest) => `${names}${rest > 0 ? ` dan ${fmtInt(rest)} lainnya` : ""}`,
    needsYou: "Chat ini menunggu Anda. Jawab atau hentikan dulu.",
    deleted: (n) => `${fmtInt(n)} chat dihapus.`, noneDeleted: "Tidak ada yang dihapus.", nothing: "Tidak ada yang bisa dihapus.",
    kept: (names, rest) => ` Tetap ada: ${names}${rest > 0 ? ` dan ${fmtInt(rest)} lainnya` : ""}.`, moreLeft: " Masih ada sisanya; jalankan lagi.",
    notStopped: (verb) => `ada chat yang tidak bisa dihentikan, jadi tidak ada yang ${verb === "delete" ? "dihapus" : "diarsipkan"}.`, noAnswer: "dasbor tidak menjawab.", notFinished: "dasbor tidak menyelesaikannya.",
    stopped: (names) => ` Sudah dihentikan: ${names}.`, checkRunning: "Pastikan dasbor berjalan, lalu coba lagi.", tryAgain: "Coba lagi; kalau tetap gagal, rinciannya ada di Logs.",
    summary: (open, past) => `${[open && `${fmtInt(open)} chat terbuka (dihentikan dulu)`, past && `${fmtInt(past)} chat lama`].filter(Boolean).join(" dan ")}.`,
  },
);
/** What every question before a delete says. The server keeps the files a while (workspace.chats.trash.ts), but no page brings them back, so none is promised. */
export const forGoodNote = (): string => SAY().forGood;
/** The idle windows "Archive older chats…" offers (the server previews the same two). */
export const CLEANUP_DAYS = [7, 30] as const;

export interface Skipped { id: string; reason: string }
export interface TrashAnswer { batch: string; trashed: string[]; skipped: Skipped[]; /** More archived chats than one call takes. */ more: boolean }
/** The dry run's answer: the ids that would go, the ones that would be skipped with why, and those with no transcript yet. */
export interface TrashCheck { ids: string[]; skipped: Skipped[]; empty?: string[] }
/** What a delete with nothing to delete answers: no request is sent. */
export const NOTHING: TrashAnswer = { batch: "", trashed: [], skipped: [], more: false };
/** Per idle window how many chats would be archived and the newest few by name; and how many are archived already. */
export interface CleanupPreview { stale: Record<string, number>; sample: Record<string, { id: string; title: string }[]>; archived: number }

/** "“Fix login”, “Payment page” and 12 more": what a window would archive; `names` are his own names for past chats. */
export function previewText(p: CleanupPreview, days: number, names: Readonly<Record<string, string>> = {}): string {
  const shown = p.sample[String(days)] ?? [];
  const rest = (p.stale[String(days)] ?? 0) - shown.length;
  return SAY().preview(shown.map((s) => `“${names[s.id] ?? s.title}”`).join(", "), rest);
}

/** Why a chat cannot be deleted right now, or null. A working chat (or one with running workers) and one waiting for the owner are refused. */
export function deleteBlock(c: { status: ManagerRow["status"] }): string | null {
  // Not in a word table: its English says "workers", which the tables refuse (workspace.words.ts), and the English stays as it is.
  if (c.status === "working" || c.status === "starting") return currentLang() === "id" ? "Chat ini masih bekerja, atau pembantunya masih berjalan. Hentikan dulu." : "It is working, or its workers are still running. Stop it first.";
  if (c.status === "needs_you") return SAY().needsYou;
  return null;
}

/**
 * Deletes chats: the server's checks run first, so a running chat is skipped (with its reason) and never stopped; the open
 * chats that will go are stopped, then the transcripts move to the trash (the answer's `batch` is the Undo). An open chat
 * with no transcript yet (no message saved) is deleted by stopping it: there is nothing to trash or undo. Nothing picked, or
 * nothing deletable, sends no delete at all.
 */
export async function deleteChats(picks: readonly ChatPick[], d: { forget: (id: string) => Promise<unknown>; trash: (ids: string[]) => Promise<TrashAnswer>; check: (ids: string[]) => Promise<TrashCheck> } = { forget, trash: trashChats, check: checkTrash }): Promise<TrashAnswer> {
  if (!picks.length) return NOTHING;
  const plan = await d.check([...new Set(picks.map((p) => p.sessionId))]);
  const go = new Set(plan.ids);
  const run = picks.filter((p) => go.has(p.sessionId));
  if (!run.length) return { ...NOTHING, skipped: plan.skipped };
  const empty = new Set(plan.empty ?? []);
  const stopOnly = new Set(run.filter((p) => p.live && empty.has(p.sessionId)).map((p) => p.sessionId));
  const done = await stopThen(run, d.forget, (ids) => {
    const rest = ids.filter((id) => !stopOnly.has(id));
    return rest.length ? d.trash(rest) : Promise.resolve(NOTHING);
  });
  return { ...done, trashed: [...stopOnly, ...done.trashed], skipped: [...plan.skipped, ...done.skipped] };
}

export const trashChats = (ids: string[]): Promise<TrashAnswer> => apiJson<TrashAnswer>("POST", `${BASE}/trash`, { json: { ids } });
/** Asks the trash route whether it would delete `ids`, without deleting (409 names why not). */
export const checkTrash = (ids: string[]): Promise<TrashCheck> => apiJson("POST", `${BASE}/trash`, { json: { ids, dryRun: true } });
/** "Delete all archived for good…": every archived chat of the project. */
export const deleteArchived= (root: string): Promise<TrashAnswer> => apiJson<TrashAnswer>("POST", `${BASE}/trash`, { json: { root, archived: true } });
export const undoDelete = (batch: string): Promise<{ sessions: string[] }> => apiJson("POST", `${BASE}/untrash`, { json: { batch } });
export const cleanupPreview = (root: string): Promise<CleanupPreview> => apiJson<CleanupPreview>("GET", `${BASE}/cleanup?${new URLSearchParams({ root })}`);
/** Archives the project's chats idle more than `days`; `ids` is what to unarchive for Undo. */
export const archiveStale = (root: string, days: number): Promise<{ archived: number; ids: string[] }> => apiJson("POST", `${BASE}/archive-stale`, { json: { root, days } });

/** Skipped chats named one by one with their reason (up to SKIP_NAMES, then "and N more"). */
const SKIP_NAMES = 3;

/** "Deleted 3 chats." plus each chat skipped and why; `titleOf` names a session id (else its short id). Nothing deleted says so plainly. */
export function deletedText(a: TrashAnswer, titleOf: (id: string) => string | undefined = () => undefined): string {
  const n = a.trashed.length;
  const t = SAY();
  const head = n ? t.deleted(n) : a.skipped.length ? t.noneDeleted : t.nothing;
  const named = a.skipped.slice(0, SKIP_NAMES).map((s) => `${nameOf({ id: s.id, title: titleOf(s.id) })} (${s.reason})`);
  const skip = named.length ? t.kept(named.join(", "), a.skipped.length - named.length) : "";
  return `${head}${skip}${a.more ? t.moreLeft : ""}`;
}

/**
 * Why an archive or delete failed, in the owner's words (it follows "Could not delete the chats: "), never the raw API text:
 * what happened, what already changed (chats stopped), and what to do. The raw detail goes to the console for a bug report.
 */
export function actionFailure(verb: "archive" | "delete", e: unknown): string {
  console.warn(`workspace: ${verb} failed: ${e instanceof Error ? e.message : String(e)}`);
  const stage = e instanceof ChatActionError ? e.stage : "act";
  const t = SAY();
  const stopped = e instanceof ChatActionError && e.stopped.length ? t.stopped(e.stopped.join(", ")) : "";
  const root = e instanceof ChatActionError ? e.cause : e;
  const offline = root instanceof FilesError && root.status === 0;
  const what = stage === "stop" ? t.notStopped(verb) : offline ? t.noAnswer : t.notFinished;
  return `${what}${stopped} ${offline ? t.checkRunning : t.tryAgain}`;
}

/** The confirm line of a delete: the exact count and kinds (open chats stop first, earlier ones just go). */
export function deleteSummary(picks: readonly Pick<ChatPick, "live">[]): string {
  const open = picks.filter((p) => p.live).length;
  return SAY().summary(open, picks.length - open);
}
