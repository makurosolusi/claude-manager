import { currentLang, type Lang } from "../../lang/lang.ts";

// The words the page uses, one per thing (F10), in English and Indonesian. A new string uses `say`; test/web.words.test.ts (what the
// workspace components show) and test/web.lang.test.ts (every word table) fail on a word of `not`.
// Stay English on both sides (docs/plans/indonesian-interface.md, section 10): chat, manager, model, token, prompt, file, folder, terminal,
// browser, commit, branch, push, diff, worktree, plugin, skill, hook, widget, tab, menu, the terms at the end of WORDS (error, download,
// board, link ...) and every menu and tab name. Sentences, verbs and everyday words are Indonesian.

/**
 * `say`: the page's word. `not`: other words for the same thing; a lower-case one counts in any case and as a plural, one with a capital only as written.
 * Indonesian words also take `nouns` (with an ending: "tautannya") and `stems` (with a prefix or an ending: "mengunduh", "unduhan").
 */
export interface PageWord { say: string; means: string; not: readonly string[]; id: { say: string; not: readonly string[]; nouns?: readonly string[]; stems?: readonly string[] } }

/** Menu and tab names that hold a banned word: written like this they pass on the Indonesian side; "task" in a sentence does not. */
const PLACE_NAMES = /^Note$|(?<![\w-])(?:My requests|Reminders|Costliest tasks|Tasks|Projects|Notes|Memory)(?![\w-])/g;

/** Everyday Indonesian that holds a banned word but is not the term: fallback, sign up, measuring tool, the economy's market, a shop's branch. */
const ORDINARY =
  /(?<![\w-])(?:(?:koneksi|model|jalur|rencana|pilihan) cadangan|daftar (?:sekarang|akun|ulang)|alat (?:ukur|bantu)|(?:harga|pangsa|segmen) pasar|pasar (?:kerja|saham|global)|(?:kantor|toko) cabang|cabang (?:toko|kantor|perusahaan|olahraga))(?:nya)?(?![\w-])/gi;

/** A term the Indonesian side says in English; `id` holds what it must not say instead. */
const term = (say: string, means: string, id: Pick<PageWord["id"], "nouns" | "stems">): PageWord => ({ say, means, not: [], id: { say, not: [], ...id } });

export const WORDS: readonly PageWord[] = [
  { say: "Needs you", means: "the list of what waits on the owner", not: ["needs attention", "action required"], id: { say: "Menunggu Anda", not: ["butuh Anda", "perlu tindakan", "menunggu Bapak"] } },
  { say: "Working now", means: "who and what runs at this moment", not: ["running now"], id: { say: "Sedang berjalan", not: ["berjalan sekarang", "sedang jalan"] } },
  { say: "Working", means: "a manager or helper is at work", not: [], id: { say: "Bekerja", not: ["Working"] } },
  { say: "helper", means: "an agent a manager gave a part of the work to", not: ["worker", "subagent", "sub-agent"], id: { say: "helper", not: ["worker", "subagent", "sub-agent", "pekerja", "subagen", "sub-agen"], nouns: ["pembantu"] } },
  { say: "task", means: "a piece of work on the board", not: [], id: { say: "tugas", not: ["task"] } },
  { say: "project", means: "a folder the managers work in", not: [], id: { say: "proyek", not: ["project", "projek"] } },
  { say: "request", means: "what the owner asked for", not: [], id: { say: "permintaan", not: ["request"] } },
  { say: "Overview", means: "the column of widgets beside the chat", not: ["the dock", "right rail"], id: { say: "Overview", not: ["ikhtisar"] } },
  { say: "Schedule", means: "the window with everything that runs on its own", not: ["Jobs"], id: { say: "Schedule", not: ["Jobs"] } },
  { say: "reminder", means: "a message at a set time", not: [], id: { say: "pengingat", not: ["reminder", "alarm"] } },
  { say: "note", means: "a page the owner or a manager wrote", not: [], id: { say: "catatan", not: ["note", "nota"] } },
  { say: "memory", means: "how much more a chat can hold", not: ["context window", "context left"], id: { say: "ingatan", not: ["memory", "memori", "sisa konteks"] } },
  { say: "Settings", means: "the page with every choice", not: ["Preferences"], id: { say: "Settings", not: ["setelan"] } },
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
  term("error", "something that went wrong", { nouns: ["galat"] }),
  term("file", "a file on disk", { stems: ["berkas"] }),
  term("download", "brings a file to this device", { stems: ["unduh"] }),
  term("upload", "sends a file from this device", { stems: ["unggah"] }),
  term("board", "tasks as cards in columns", { nouns: ["papan"] }),
  term("clipboard", "where a copy waits", { nouns: ["papan klip"] }),
  term("keyboard", "the keys he types on", { nouns: ["papan ketik"] }),
  term("list", "things one under another", { nouns: ["daftar"] }),
  term("grid", "things in rows and columns", { nouns: ["kisi"] }),
  term("timeline", "things along time", { nouns: ["garis waktu", "linimasa"] }),
  term("link", "an address to click", { nouns: ["tautan"] }),
  term("backup", "a copy kept in case of loss", { stems: ["cadang"] }),
  term("dashboard", "the web pages of this app", { nouns: ["dasbor"] }),
  term("preview", "a look before opening or saving", { stems: ["pratinjau"] }),
  term("tool", "what Claude or an agent works with", { nouns: ["alat", "perkakas"] }),
  term("Workspace", "the page with the chat", { nouns: ["ruang kerja"] }),
  term("Inbox", "the page with conversations", { nouns: ["kotak masuk"] }),
  term("screenshot", "a picture of the screen", { nouns: ["tangkapan layar"] }),
  term("shortcut", "keys that do something at once", { nouns: ["pintasan"] }),
  term("sidebar", "the column at the side", { nouns: ["bilah samping"] }),
  term("address bar", "where a web address is typed", { nouns: ["bilah alamat"] }),
  term("password", "the secret that signs in", { nouns: ["sandi", "kata sandi"] }),
  term("online", "connected", { nouns: ["daring"] }),
  term("offline", "not connected", { nouns: ["luring"] }),
  term("branch", "a git branch", { nouns: ["cabang"] }),
  term("Market", "where agents are hired from", { nouns: ["pasar"] }),
  term("browser", "the program that shows web pages", { nouns: ["peramban"] }),
];

const pattern = (twin: string) => new RegExp(`(?<![\\w-])${twin}${/^[A-Z]/.test(twin) ? "" : "s?"}(?![\\w-])`, /^[A-Z]/.test(twin) ? "g" : "gi");
const ENDING = "(?:nya|ku|mu|lah|kah)?";
const PREFIX = "(?:(?:di|ke|se|ter|ber|memper|diper|me(?:ng|n|m)?|pe(?:ng|n|m)?)-?)?";
const nounPattern = (noun: string) => new RegExp(`(?<![\\w-])${noun}${ENDING}(?![\\w-])`, "gi");
const stemPattern = (stem: string) => new RegExp(`(?<![\\w-])${PREFIX}${stem}(?:kan|an|i)?${ENDING}(?![\\w-])`, "gi");
const banned = (w: PageWord, lang: Lang): { say: string; patterns: RegExp[] } =>
  lang === "id"
    ? { say: w.id.say, patterns: [...w.id.not.map(pattern), ...(w.id.nouns ?? []).map(nounPattern), ...(w.id.stems ?? []).map(stemPattern)] }
    : { say: w.say, patterns: w.not.map(pattern) };

/** The banned twins in `text`, with the word to use instead. */
export const twinsIn = (text: string, lang: Lang = currentLang()): { found: string; say: string }[] => {
  const read = lang === "id" ? text.replace(PLACE_NAMES, " ").replace(ORDINARY, " ") : text;
  return WORDS.map((w) => banned(w, lang)).flatMap(({ say, patterns }) => patterns.flatMap((p) => [...read.matchAll(p)].map((m) => ({ found: m[0], say }))));
};
