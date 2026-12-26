// The words of the head, the suggestions and the page frame of the Machine page.
import { words } from "../../lang/lang.ts";
import { fmtTime, plural } from "./format.ts";

export const HEAD_SAY = words(
  {
    label: { memory: "Memory", cpu: "Processor", disk: "Disk" },
    loading: "Reading this computer…", retry: "Try again", failed: (what: string, why: string) => `Could not read ${what}: ${why}.`,
    seeAdvice: "See what to do", seeDisk: "See what uses the disk",
    checking: "Checking what is worth doing…", noCpu: "This computer does not report how busy the processor is.",
    lineLabel: (what: string) => `${what}, last 24 hours`, fullest: (when: string, value: string) => `Fullest ${when}, ${value}`,
    busiest: (when: string, value: string) => `Busiest ${when}, ${value}`, free: (size: string) => `${size} free`, at: (when: string, value: string) => `${when} · ${value}`,
    changed: (size: string, more: boolean) => `${more ? "+" : "−"}${size} since yesterday`,
    hardest: "Working hardest now", nothingBusy: "Nothing is working hard right now.", core: (pct: string) => `${pct}% of one core`,
    tidied: (when: string, size: string) => `Tidied by itself ${when}: ${size} of leftovers to the Trash`,
    today: (time: string) => `today ${time}`, yesterday: (time: string) => `yesterday ${time}`,
    worth: "Worth doing", moreFor: (name: string) => `More for ${name}`, notNow: "Not now", seeThem: "See them", showIt: "Show it",
    whatGoes: "What goes", hideWhat: "Hide the list", working: "Working…",
    moved: (size: string) => `Moved ${size} to the Trash.`,
    freeLater: (days: number) => `The space is free in ${plural(days, "day")}, or now with Empty Trash.`,
    leftOut: (names: string) => `Left out: ${names}.`, nothingTidied: "Nothing was tidied.", undo: "Undo",
    picturesAsk: "Delete the deleted pictures for good?",
    picturesBody: (size: string) => `Permanently delete the ${size} of pictures you deleted? This can't be undone. Deleted chats keep their pictures until those chats are purged.`,
    picturesGone: (n: number, size: string) => `Deleted ${plural(n, "picture")}, freed ${size}.`,
    picturesKept: (n: number) => `Kept ${n} that a chat still shows.`,
    emptyTrashAsk: "Empty Trash",
  },
  {
    label: { memory: "RAM", cpu: "Prosesor", disk: "Disk" },
    loading: "Sedang membaca komputer ini…", retry: "Coba lagi", failed: (what, why) => `${what} tidak bisa dibaca: ${why}.`,
    seeAdvice: "Lihat saran", seeDisk: "Lihat pemakai disk",
    checking: "Sedang memeriksa apa yang layak dikerjakan…", noCpu: "Komputer ini tidak melaporkan seberapa sibuk prosesornya.",
    lineLabel: (what) => `${what}, 24 jam terakhir`, fullest: (when, value) => `Terpenuh ${when}, ${value}`,
    busiest: (when, value) => `Tersibuk ${when}, ${value}`, free: (size) => `${size} kosong`, at: (when, value) => `${when} · ${value}`,
    changed: (size, more) => `${more ? "+" : "−"}${size} sejak kemarin`,
    hardest: "Paling sibuk sekarang", nothingBusy: "Tidak ada yang bekerja berat sekarang.", core: (pct) => `${pct}% dari satu core`,
    tidied: (when, size) => `Dirapikan otomatis ${when}: ${size} file sisa dipindah ke Trash`,
    today: (time) => `hari ini ${time}`, yesterday: (time) => `kemarin ${time}`,
    worth: "Layak dikerjakan", moreFor: (name) => `Lainnya untuk ${name}`, notNow: "Nanti saja", seeThem: "Lihat", showIt: "Tampilkan",
    whatGoes: "Apa saja yang dibuang", hideWhat: "Tutup list", working: "Memproses…",
    moved: (size) => `${size} dipindah ke Trash.`,
    freeLater: (days) => `Ruang disk kembali ${days} hari lagi, atau sekarang lewat Kosongkan Trash.`,
    leftOut: (names) => `Dilewati: ${names}.`, nothingTidied: "Tidak ada yang dirapikan.", undo: "Batalkan",
    picturesAsk: "Hapus permanen gambar yang dihapus?",
    picturesBody: (size) => `Hapus permanen ${size} gambar yang sudah Anda hapus? Ini tidak bisa dibatalkan. Chat yang dihapus tetap menyimpan gambarnya sampai chat itu dibuang permanen.`,
    picturesGone: (n, size) => `${n} gambar dihapus, ${size} dibebaskan.`,
    picturesKept: (n) => `${n} dipertahankan karena masih tampil di chat.`,
    emptyTrashAsk: "Kosongkan Trash",
  },
);

const pad = (n: number) => String(n).padStart(2, "0");
export const clockText = (at: number): string => `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}`;

/** "today 14:20", "yesterday 14:20", else the date and time. */
export function whenText(at: number, now: number): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(at) === day(now)) return HEAD_SAY().today(clockText(at));
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  if (day(at) === before.toDateString()) return HEAD_SAY().yesterday(clockText(at));
  return fmtTime(new Date(at).toISOString(), now);
}
