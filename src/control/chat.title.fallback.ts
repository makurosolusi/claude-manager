// The last-resort chat title, "<folder> · <day>": shared by the server's resolver (server/chat.title.ts) and the web page,
// which shows it for a record the host has not titled yet, so the two never differ. Pure, no Node imports, so the page can bundle it.

/** Words that open a chat without saying what it is about; a title made only of these is generic. */
const FILLER = new Set("baru lanjut lanjutkan halo hai hi hey hello test tes testing cek check lagi coba ok oke okay ya yes sip go continue again new chat kerjakan mulai start pagi siang sore malam selamat pak bapak manager please tolong".split(" "));
/** A title that is a file, or only points at one ("Read /x/plan.md and ..."). */
const PATH = /^(?:(?:read|open|see|baca|buka|lihat)\s+)?@?(?:(?:~|\.{1,2})?\/\S+|(?:[\w.@-]+\/)+[\w.-]+\.\w+$)/i;

/** True for a title that does not say what the chat is about: empty, only filler words, or a file path. */
export function isGenericTitle(title: string): boolean {
  const t = title.trim();
  if (!t || PATH.test(t)) return true;
  const words = t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.every((w) => FILLER.has(w));
}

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
