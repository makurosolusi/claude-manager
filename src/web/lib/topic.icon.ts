import {
  AudioLines, BellRing, Bot, Brain, Bug, Cable, CalendarClock, ChartGantt, Clapperboard, ClipboardList, Coins, FileText, Gauge, Globe, Image, Languages, Laptop, LayoutDashboard, Lightbulb,
  MessagesSquare, MousePointerClick, Rocket, Scissors, Search, Send, Settings, Shapes, Sparkles, Users, type LucideIcon,
} from "lucide-react";

// A request's own picture, read from its short name, Indonesian or English (docs/plans/marks-everywhere.md, step 3).
// Whole words only; the first row that has any word of the name wins, so what it is about beats the form it takes.
const TABLE: readonly (readonly [LucideIcon, string])[] = [
  [Rocket, "rilis dirilis merilis pasang pasangkan dipasang memasang pemasangan pembaruan perbarui diperbarui memperbarui versi release released install installed installer installing update updated"],
  [CalendarClock, "jadwal jadwalkan terjadwal dijadwalkan penjadwalan schedule scheduled scheduling"],
  [BellRing, "pengingat ingatkan diingatkan mengingatkan reminder"],
  [Clapperboard, "video rekam rekaman merekam direkam record recording"],
  [AudioLines, "suara bersuara bunyi ucap ucapan diucapkan mengucapkan voice sound"],
  [Send, "telegram"],
  [Globe, "browser tiktok situs website"],
  [Cable, "koneksi client terputus putus jaringan connection network"],
  [Coins, "kuota biaya token quota cost"],
  [Brain, "ingatan otak brain memory"],
  [Languages, "terjemah terjemahan terjemahkan diterjemahkan penerjemahan bahasa istilah translate translated translation language"],
  [Sparkles, "animasi gerak gerakan bergerak halus animation animated motion"],
  [Users, "nama wajah kontak people orang manager name face contact"],
  [Bot, "agen agent helper prompt central"],
  [Shapes, "ikon penanda tanda tema warna icon mark theme colour color"],
  [Image, "gambar foto bukti screenshot picture image proof"],
  [ChartGantt, "garis-waktu jam timeline clock"],
  [Lightbulb, "ide idea"],
  [FileText, "berkas file dokumen document catatan readme laporan ringkasan note report summary"],
  [Search, "search cari pencarian mencari saring saringan sisir find filter"],
  [Bug, "bug macet hilang salah nyasar ganda dobel stuck lost wrong double broken"],
  [Gauge, "cepat percepat dipercepat mempercepat tahan fast faster speed"],
  [Scissors, "bersih bersihkan dibersihkan membersihkan pembersihan tutup ditutup menutup rapikan dirapikan merapikan clean cleanup close tidy"],
  [Settings, "pengaturan setelan setting settings"],
  [Laptop, "machine mesin aplikasi computer komputer app"],
  [MousePointerClick, "klik diklik tombol click button"],
  [MessagesSquare, "obrolan chat balas balasan membalas dibalas bahas membahas dibahas tanya bertanya pertanyaan pesan reply replies ask message discuss discussion"],
  [LayoutDashboard, "kartu widget board dashboard halaman panel workspace komponen card page"],
];
const ROWS = TABLE.map(([icon, list]) => [icon, list.split(" ")] as const);

/** The picture of what a request named `name` is about; `ClipboardList` when no word says. Paths are no words of it. */
export function topicIcon(name: string): LucideIcon {
  const prose = name.toLowerCase().split(/\s+/).filter((w) => !/[/\\]/.test(w)).join(" ");
  const parts = prose.match(/[\p{L}\p{N}]+/gu) ?? [];
  // A word also counts without Indonesian "-nya" or a plural "s"; two neighbours count as one "a-b" term.
  const found = new Set(parts.flatMap((w, i) => [w, w.replace(/nya$/, ""), w.replace(/s$/, ""), `${w}-${parts[i + 1]}`]));
  return ROWS.find(([, list]) => list.some((w) => found.has(w)))?.[0] ?? ClipboardList;
}
