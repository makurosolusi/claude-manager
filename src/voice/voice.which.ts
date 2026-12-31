// Which language a text is written in, for what is read aloud (docs/plans/spoken-language-2026-12.md). A short sentence often holds
// no telling word, so a text decides only on clear evidence; otherwise the language stays what it was.

export type PlainLang = "id" | "en";

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

const EN = words(
  "the a an is are was were be been has have had will would can could should do does did not and or but if of to in on at for from with by as it its " +
    "this that these those there here you your we our they their i he she what when where why who how which then now after before again only also all some any no yes done",
);
const ID = words(
  "saya anda kami kita ia dia yang dan di ke dari pada itu ini tidak bukan belum sudah masih sedang akan bisa boleh harus perlu ada jadi atau tetapi tapi karena " +
    "kalau jika saat setelah sesudah sebelum sampai sekarang lagi juga hanya saja semua setiap satu dua tiga empat lima untuk dengan tanpa oleh dalam lewat seperti " +
    "sebagai agar supaya lalu kemudian begitu benar salah selesai siap baru lama lebih paling sangat cukup sekitar pukul jam hari menit detik kamu aku apa siapa " +
    "kapan kenapa bagaimana berapa tolong coba lihat buka tutup tekan baca kirim cek periksa pasang jalan berjalan bekerja hasil berkas gambar halaman tombol layar " +
    "suara kata kalimat pesan jawaban tugas pekerjaan perbaikan perubahan versi terbukti ketemu lulus gagal bagian tempat contoh nanti besok kemarin tinggal " +
    "ternyata mulai antara terima kasih",
);
/** Indonesian by its shape: the possessive "-nya", and a verb's prefix with its suffix. Six and seven letters at least. */
const ID_SHAPE = /^(?:\p{L}{3,}nya|(?=\p{L}{7})(?:di|ter|ber|meng|meny|mem|men)\p{L}*(?:kan|i))$/u;

/** What is named rather than said, so it tells nothing about the sentence around it: code, quoted names and addresses. */
const NAMED_RE = /```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|(?<![\p{L}\p{N}])'(?:[^'\n]|'(?=\p{L}))*'(?![\p{L}\p{N}])|(?<=\])\([^)\s]*\)|\b(?:https?:\/\/|www\.)\S+/gu;

/** A whole word: letters inside an id ("r-a0157a36") are none. */
const WORD_RE = /(?<![\p{L}\p{N}])\p{L}+(?![\p{L}\p{N}])/gu;

/** The language `text` is clearly written in, else null. */
export function clearLang(text: string): PlainLang | null {
  let id = 0;
  let en = 0;
  for (const word of text.replace(NAMED_RE, " ").toLowerCase().match(WORD_RE) ?? []) {
    if (EN.has(word)) en++;
    else if (ID.has(word) || ID_SHAPE.test(word)) id++;
  }
  // One Indonesian word is enough; English words turn up alone in Indonesian text ("OK", "Done"), so it takes two.
  if (id > en) return "id";
  return en > id && en >= 2 ? "en" : null;
}

/** The language of `text`; `before` when it does not clearly say. */
export const plainLang = (text: string, before: PlainLang = "en"): PlainLang => clearLang(text) ?? before;
