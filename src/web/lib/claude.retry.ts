import { words } from "../../lang/lang.ts";

export interface RetryInfo {
  attempt: number;
  max: number;
  /** HTTP status of the failed API call, when the CLI reported one. */
  status: number | null;
  /** Error code or type, such as `rate_limit_error`, `overloaded` or `authentication_failed`. */
  error: string;
}

const has = (r: RetryInfo, status: number[], word: RegExp) => (r.status !== null && status.includes(r.status)) || word.test(r.error);

/** Where the owner fixes a connection. */
const WHERE = words({ connections: "Settings › Claude › Connections" }, { connections: "Settings › Claude › Connections" });
const SAY = words(
  {
    still: (c: string, where: string) => `Connection ${c} is still rate limited. claude-manager switches to the next healthy connection when it can; add one or check the list in ${where}.`,
    hit: (c: string, count: string) => `Connection ${c} hit its rate limit. Retrying${count}…`,
    rejected: (c: string, where: string) => `Connection ${c} was rejected. Replace its token in ${where}.`,
    lasting: "Claude's rate limit is still in effect. Try again in a few minutes, or switch to a lighter model.",
    limit: (count: string) => `Your Claude account hit its rate limit. Retrying${count}…`,
    overloaded: (count: string) => `Claude is overloaded right now. Retrying${count}…`,
    signIn: "Claude rejected the sign-in. Sign in again from Settings.",
    other: (count: string) => `Something went wrong on Claude's side. Trying again${count}.`,
    count: (attempt: number, max: number) => ` (${attempt} of ${max})`,
    sent: (name: string) => `Sent — ${name} will see it at its next step`, sending: "Sending…",
    follows: (name: string) => `Sent — ${name}'s full answer follows`,
  },
  {
    still: (c, where) => `Koneksi ${c} masih kena batas pemakaian. claude-manager pindah ke koneksi sehat berikutnya kalau bisa; tambahkan satu atau periksa list-nya di ${where}.`,
    hit: (c, count) => `Koneksi ${c} kena batas pemakaian. Mencoba lagi${count}…`,
    rejected: (c, where) => `Koneksi ${c} ditolak. Ganti tokennya di ${where}.`,
    lasting: "Batas pemakaian Claude masih berlaku. Coba lagi beberapa menit lagi, atau ganti ke model yang lebih ringan.",
    limit: (count) => `Akun Claude Anda kena batas pemakaian. Mencoba lagi${count}…`,
    overloaded: (count) => `Claude sedang kewalahan. Mencoba lagi${count}…`,
    signIn: "Claude menolak login. Masuk lagi dari Settings.",
    other: (count) => `Ada yang salah di sisi Claude. Mencoba lagi${count}.`,
    count: (attempt, max) => ` (${attempt} dari ${max})`,
    sent: (name) => `Terkirim — ${name} akan melihatnya di langkah berikutnya`, sending: "Mengirim…",
    follows: (name) => `Terkirim — jawaban lengkap ${name} menyusul`,
  },
);

/**
 * The chat line for an API call Claude is retrying; wording follows the cause, never carries ids or keys. With the
 * name of the connection the chat uses, a rate limit or rejection names it and says where to fix it.
 */
export function retryNote(r: RetryInfo, connection?: string | null): string {
  const last = r.max > 0 && r.attempt >= r.max;
  const t = SAY();
  const count = r.max > 0 ? t.count(r.attempt, r.max) : "";
  if (connection && has(r, [429], /rate_limit/i)) return last ? t.still(connection, WHERE().connections) : t.hit(connection, count);
  if (connection && has(r, [401, 403], /authentication|permission/i)) return t.rejected(connection, WHERE().connections);
  if (has(r, [429], /rate_limit/i)) return last ? t.lasting : t.limit(count);
  if (has(r, [529], /overloaded/i)) return t.overloaded(count);
  if (has(r, [401, 403], /authentication|permission/i)) return t.signIn;
  return t.other(count);
}

/** What a message waits on after the host accepted it: Claude Code reads it at its next step of the running turn, and the host echoes it then. */
export const pendingLabel = (accepted: boolean, running: boolean, name = "Claude", answered = false): string =>
  accepted && running ? SAY()[answered ? "follows" : "sent"](name) : SAY().sending;
