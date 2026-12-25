import type { ReportView } from "./nodes.client.ts";
import { currentLang } from "../../lang/lang.ts";
import { REMOTES_SAY } from "./remotes.words.ts";

/** Consecutive identical reports as one row: `head` is the newest, `ids` all of them, `day` set on the first handled group of a day. */
export interface ReportGroup { head: ReportView; ids: string[]; count: number; day?: string }

const DAY_MS = 86_400_000;
const startOfDay = (t: number): number => new Date(t).setHours(0, 0, 0, 0);

/** "Today", "Yesterday", else the date (with the year when it is not this year's). */
export function dayLabel(at: number, now: number): string {
  const diff = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (diff <= 0) return REMOTES_SAY().today;
  if (diff === 1) return REMOTES_SAY().yesterday;
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(currentLang() === "id" ? "id-ID" : "en-GB",{ day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

const sameRun = (a: ReportView, b: ReportView): boolean =>
  !a.ackedAt === !b.ackedAt && a.kind === b.kind && a.title === b.title && a.from === b.from;

/** Merges neighbouring reports of the same read state, kind, title and sender, and marks where each day of handled reports starts. Rows keep the server's order. */
export function groupReports(rows: readonly ReportView[], now: number): ReportGroup[] {
  const groups: ReportGroup[] = [];
  for (const r of rows) {
    const last = groups[groups.length - 1];
    if (last && sameRun(last.head, r)) { last.ids.push(r.id); last.count++; continue; }
    groups.push({ head: r, ids: [r.id], count: 1 });
  }
  let prev: number | null = null;
  for (const g of groups) {
    if (!g.head.ackedAt) continue;
    const day = startOfDay(g.head.createdAt);
    if (day !== prev) g.day = dayLabel(g.head.createdAt, now);
    prev = day;
  }
  return groups;
}
