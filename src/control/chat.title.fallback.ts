// The last-resort chat title, "<project> · <day>": shared by the server's resolver (server/chat.title.ts) and the web page,
// which shows it for a record the host has not titled yet. Pure, no Node imports, so the page can bundle it.

const pad = (n: number) => String(n).padStart(2, "0");

/** The local calendar day of an ISO time as YYYY-MM-DD; "" when it is no valid time. */
export function chatDay(iso: string | null | undefined): string {
  const d = new Date(iso ?? "");
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "<project> · <day>", or the project alone when the day is unknown. */
export function fallbackTitle(project: string, createdAt: string | null | undefined): string {
  const day = chatDay(createdAt);
  return day ? `${project} · ${day}` : project;
}
