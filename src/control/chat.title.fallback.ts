// The last-resort chat title, "<folder> · <day>": shared by the server's resolver (server/chat.title.ts) and the web page,
// which shows it for a record the host has not titled yet, so the two never differ. Pure, no Node imports, so the page can bundle it.

const pad = (n: number) => String(n).padStart(2, "0");

/** The local calendar day of an ISO time as YYYY-MM-DD; "" when it is no valid time. */
export function chatDay(iso: string | null | undefined): string {
  const d = new Date(iso ?? "");
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The last folder of a path, either separator ("web" for "/home/a/acme/web"). */
export const folderOf = (cwd: string): string => cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;

/** "<folder of cwd> · <day>", or the folder alone when the day is unknown. */
export function fallbackTitle(cwd: string, createdAt: string | null | undefined): string {
  const day = chatDay(createdAt);
  return day ? `${folderOf(cwd)} · ${day}` : folderOf(cwd);
}
