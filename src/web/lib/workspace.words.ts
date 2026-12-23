import { currentLang, type Lang } from "../../lang/lang.ts";

// The words the page uses, one per thing (F10), in English and Indonesian. A new string uses `say`; test/web.words.test.ts (what the
// workspace components show) and test/web.lang.test.ts (every word table) fail on a word of `not`.
// Never translated: chat, manager, model, token, prompt, file, folder, terminal, browser, commit, branch, push, diff, worktree, plugin, skill, hook.

/** `say`: the page's word. `not`: other words for the same thing; a lower-case one counts in any case and as a plural, one with a capital only as written. */
export interface PageWord { say: string; means: string; not: readonly string[]; id: { say: string; not: readonly string[] } }

export const WORDS: readonly PageWord[] = [
  { say: "Needs you", means: "the list of what waits on the owner", not: ["needs attention", "action required"], id: { say: "Menunggu Anda", not: ["butuh Anda", "perlu tindakan", "menunggu Bapak"] } },
  { say: "Working now", means: "who and what runs at this moment", not: ["running now"], id: { say: "Sedang berjalan", not: ["berjalan sekarang", "sedang jalan"] } },
  { say: "Working", means: "a manager or helper is at work", not: [], id: { say: "Bekerja", not: ["Working"] } },
  { say: "helper", means: "an agent a manager gave a part of the work to", not: ["worker", "subagent", "sub-agent"], id: { say: "pembantu", not: ["helper", "pekerja", "subagen", "sub-agen"] } },
  { say: "task", means: "a piece of work on the board", not: [], id: { say: "tugas", not: ["task"] } },
  { say: "project", means: "a folder the managers work in", not: [], id: { say: "proyek", not: ["project", "projek"] } },
  { say: "request", means: "what the owner asked for", not: [], id: { say: "permintaan", not: ["request"] } },
  { say: "Overview", means: "the column of widgets beside the chat", not: ["the dock", "right rail"], id: { say: "Ringkasan", not: ["Overview", "ikhtisar"] } },
  { say: "Schedule", means: "the window with everything that runs on its own", not: ["Jobs"], id: { say: "Jadwal", not: ["Schedule", "Jobs"] } },
  { say: "reminder", means: "a message at a set time", not: [], id: { say: "pengingat", not: ["reminder", "alarm"] } },
  { say: "note", means: "a page the owner or a manager wrote", not: [], id: { say: "catatan", not: ["note", "nota"] } },
  { say: "memory", means: "how much more a chat can hold", not: ["context window", "context left"], id: { say: "ingatan", not: ["memory", "memori", "sisa konteks"] } },
  { say: "Settings", means: "the page with every choice", not: ["Preferences"], id: { say: "Pengaturan", not: ["Settings", "setelan"] } },
  { say: "Search", means: "looks for something", not: [], id: { say: "Cari", not: ["Search", "telusuri"] } },
  { say: "Send", means: "sends a message", not: [], id: { say: "Kirim", not: ["Send"] } },
  { say: "Stop", means: "ends what runs", not: [], id: { say: "Hentikan", not: ["Stop", "setop"] } },
  { say: "Undo", means: "takes back what was just done", not: [], id: { say: "Batalkan", not: ["Undo", "urungkan"] } },
  { say: "Cancel", means: "closes without doing anything; never \"Batalkan\", which takes back", not: [], id: { say: "Tidak jadi", not: ["Cancel"] } },
  { say: "Save", means: "keeps a change", not: [], id: { say: "Simpan", not: ["Save"] } },
  { say: "Delete", means: "removes for good", not: [], id: { say: "Hapus", not: ["Delete"] } },
  { say: "Archive", means: "puts away, can come back", not: [], id: { say: "Arsipkan", not: ["Archive"] } },
  { say: "Allow", means: "says yes to a step", not: [], id: { say: "Izinkan", not: ["Allow", "ijinkan", "perbolehkan"] } },
  { say: "Deny", means: "says no to a step", not: [], id: { say: "Tolak", not: ["Deny"] } },
  { say: "Done", means: "finished well", not: [], id: { say: "Selesai", not: ["Done", "kelar"] } },
  { say: "Failed", means: "ended without doing it", not: [], id: { say: "Gagal", not: ["Failed"] } },
  { say: "Paused", means: "stands still until it goes on", not: [], id: { say: "Dijeda", not: ["Paused"] } },
  { say: "Retry", means: "does it once more", not: [], id: { say: "Coba lagi", not: ["Retry"] } },
  { say: "Later", means: "not now", not: [], id: { say: "Nanti", not: ["Later"] } },
  { say: "Cost", means: "what it spent", not: [], id: { say: "Biaya", not: ["Cost", "ongkos"] } },
  { say: "Don't ask", means: "the mode in which Claude runs without asking", not: ["bypass permission", "skip permission", "yolo"], id: { say: "Tanpa bertanya", not: ["jangan tanya", "lewati izin"] } },
];

const pattern = (twin: string) => new RegExp(`(?<![\\w-])${twin}${/^[A-Z]/.test(twin) ? "" : "s?"}(?![\\w-])`, /^[A-Z]/.test(twin) ? "g" : "gi");

/** The banned twins in `text`, with the word to use instead. */
export const twinsIn = (text: string, lang: Lang = currentLang()): { found: string; say: string }[] =>
  WORDS.map((w) => (lang === "id" ? w.id : w)).flatMap((w) => w.not.flatMap((n) => [...text.matchAll(pattern(n))].map((m) => ({ found: m[0], say: w.say }))));
