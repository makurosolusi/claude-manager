import { words } from "../../lang/lang.ts";

/** Names kept in the header line; the others are counted. */
const NAMES_MAX = 2;
const many = (names: readonly string[], and: string, others: (n: number) => string): string => {
  const shown = names.length > NAMES_MAX ? [...names.slice(0, NAMES_MAX), others(names.length - NAMES_MAX)] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} ${and} ${shown.at(-1)}` : (shown[0] ?? "");
};

/** The words of the smart Browser page: header line, suggestions, profile rows and recent cards. */
export const BROWSER_SMART_SAY = words(
  {
    you: "you", You: "You",
    loading: "Checking the browsers…",
    unread: "Could not read the browsers",
    unreadLine: "Try again in a moment.",
    historyUnread: "Could not read the history",
    needs: (who: string) => `${who} needs you`,
    open: (n: number) => `${n} browser${n === 1 ? "" : "s"} open`,
    working: (names: readonly string[]) => `${many(names, "and", (n) => `${n} more`)} ${names.length > 1 ? "are" : "is"} working`,
    yours: (n: number) => (n === 1 ? "You are using it" : "You are using them"),
    none: "No browser is open",
    usedOne: (who: string, ago: string) => `${who} used one ${ago}`,
    room: (n: number) => `room for ${n} at once`,
    roomMore: (n: number) => `room for ${n} more`,
    noRoom: "no room for another: close one first",
    leftoverName: (n: number) => (n === 1 ? "1 profile looks like a leftover" : `${n} profiles look like leftovers`),
    leftoverWhy: (days: number) => `Not used for ${days} days, no login recorded`,
    toTrash: "Move to Trash",
    failedName: (who: string) => `${who}'s last browser stopped on an error`,
    yourFailedName: "Your last browser stopped on an error",
    failedOn: (why: string, place: string) => `${why} on ${place}`,
    seeWhat: "See what happened",
    videoPanel: "Used by the video panel",
    inUse: (who: string | null) => (who ? `In use by ${who}` : "In use"),
    opensCopy: (state: string) => `${state}: opens a copy`,
    used: (ago: string, who: string | null) => (who ? `Used ${ago} by ${who}` : `Used ${ago}`),
    notUsed: "Not used yet",
    loggedIn: (ago: string) => `Logged in ${ago}`,
    sessions: (n: number) => `${n} session${n === 1 ? "" : "s"}`,
  },
  {
    you: "Anda", You: "Anda",
    loading: "Memeriksa browser…",
    unread: "Browser tidak bisa dibaca",
    unreadLine: "Coba lagi sebentar.",
    historyUnread: "Riwayat tidak bisa dibaca",
    needs: (who) => `${who} menunggu Anda`,
    open: (n) => `${n} browser terbuka`,
    working: (names) => `${many(names, "dan", (n) => `${n} lainnya`)} sedang bekerja`,
    yours: (n) => (n === 1 ? "Anda sedang memakainya" : "Anda sedang memakai semuanya"),
    none: "Tidak ada browser yang terbuka",
    usedOne: (who, ago) => `${who} memakainya ${ago}`,
    room: (n) => `muat ${n} sekaligus`,
    roomMore: (n) => `muat ${n} lagi`,
    noRoom: "tidak muat lagi: tutup satu dulu",
    leftoverName: (n) => `${n} profil tampaknya sisa`,
    leftoverWhy: (days) => `Tidak dipakai ${days} hari, tidak ada login yang tercatat`,
    toTrash: "Pindahkan ke Sampah",
    failedName: (who) => `Browser terakhir ${who} berhenti karena error`,
    yourFailedName: "Browser terakhir Anda berhenti karena error",
    failedOn: (why, place) => `${why} di ${place}`,
    seeWhat: "Lihat kejadiannya",
    videoPanel: "Dipakai panel video",
    inUse: (who) => (who ? `Sedang dipakai ${who}` : "Sedang dipakai"),
    opensCopy: (state) => `${state}: yang dibuka salinannya`,
    used: (ago, who) => (who ? `Dipakai ${who} ${ago}` : `Dipakai ${ago}`),
    notUsed: "Belum pernah dipakai",
    loggedIn: (ago) => `Login ${ago}`,
    sessions: (n) => `${n} sesi`,
  },
);
