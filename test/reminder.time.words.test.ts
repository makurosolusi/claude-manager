import { describe, expect, test } from "bun:test";
import { parseDue, splitQuickAdd } from "../src/reminders/reminder.time.ts";

// W7: one line in Indonesian or English, read by fixed rules; what could mean two times is never guessed.
// test-only clock: Wednesday 2026-12-02 10:00 local
const NOW = new Date(2026, 11, 2, 10, 0, 0);
const at = (d: number, h = 9, mi = 0, mo = 12, y = 2026) => new Date(y, mo - 1, d, h, mi).toISOString();
const after = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();

describe("a line is a task and its time", () => {
  const table: [line: string, text: string, due: string][] = [
    ["bayar server besok jam 9", "bayar server", at(3)],
    ["call the bank tomorrow 9am", "call the bank", at(3)],
    ["bayar server besok", "bayar server", at(3)],
    ["bayar server lusa", "bayar server", at(4)],
    ["bayar server lusa jam 14.30", "bayar server", at(4, 14, 30)],
    ["telepon ibu nanti malam", "telepon ibu", at(2, 18)],
    ["telepon ibu nanti malam jam 8", "telepon ibu", at(2, 20)],
    ["telepon ibu malam ini jam 9", "telepon ibu", at(2, 21)],
    ["telepon ibu jam 9 malam", "telepon ibu", at(2, 21)],
    ["telepon ibu jam 9", "telepon ibu", at(3)], // 09:00 has passed today
    ["telepon ibu jam 11", "telepon ibu", at(2, 11)],
    ["jemput anak jam 3 sore", "jemput anak", at(2, 15)],
    ["jemput anak nanti jam 3", "jemput anak", at(2, 15)], // later today: only 15:00 is ahead
    ["jemput anak hari ini jam 3", "jemput anak", at(2, 15)],
    ["makan siang jam 1 siang", "makan siang", at(2, 13)],
    ["rapat senin depan", "rapat", at(7)],
    ["rapat senin depan jam 9 malam", "rapat", at(7, 21)],
    ["rapat hari Jum'at jam 10.15", "rapat", at(4, 10, 15)],
    ["rapat jumat jam setengah 10", "rapat", at(4, 9, 30)],
    ["ibadah hari minggu jam 8", "ibadah", at(6, 8)],
    ["cek laporan minggu depan", "cek laporan", at(7)],
    ["angkat jemuran 2 jam lagi", "angkat jemuran", after(120)],
    ["matikan oven dalam 30 menit", "matikan oven", after(30)],
    ["matikan oven setengah jam lagi", "matikan oven", after(30)],
    ["matikan oven sejam lagi", "matikan oven", after(60)],
    ["cek roti 1 jam 30 menit lagi", "cek roti", after(90)],
    ["perpanjang domain 3 hari lagi", "perpanjang domain", at(5, 10)],
    ["perpanjang domain 3 hari lagi jam 9", "perpanjang domain", at(5)],
    ["perpanjang domain 2 minggu lagi", "perpanjang domain", at(16, 10)],
    ["bayar pajak tanggal 25", "bayar pajak", at(25)],
    ["bayar pajak 25 desember jam 10 pagi", "bayar pajak", at(25, 10)],
    ["bayar pajak 1 des", "bayar pajak", at(1, 9, 0, 12, 2027)], // passed this year
    ["pay tax on jan 15 8am", "pay tax", at(15, 8, 0, 1, 2027)],
    ["besok jam 9 bayar server", "bayar server", at(3)],
    ["besok kirim laporan jam 8", "kirim laporan", at(3, 8)], // the day at one end, the clock at the other
    ["jam 8 malam telepon ibu besok", "telepon ibu", at(3, 20)],
    ["bayar server besok pagi", "bayar server", at(3)],
    ["bayar server besok malam", "bayar server", at(3, 18)],
    ["call mom tomorrow evening at 7", "call mom", at(3, 19)],
    ["call mom tonight 9pm", "call mom", at(2, 21)],
    ["call mom at 8 tonight", "call mom", at(2, 20)],
    ["water the plants the day after tomorrow", "water the plants", at(4)],
    ["call the bank in an hour", "call the bank", after(60)],
    ["renew the cert in 2 weeks", "renew the cert", at(16, 10)],
    ["ship it this friday 5pm", "ship it", at(4, 17)],
    ["tidur jam 12 malam", "tidur", at(3, 0)],
    ["beli 2 roti besok", "beli 2 roti", at(3)],
    ["cek tiap halaman besok jam 9", "cek tiap halaman", at(3)], // "tiap" is an ordinary word here
  ];
  for (const [line, text, due] of table) test(line, () => expect(splitQuickAdd(line, NOW)).toMatchObject({ text, due }));
});

describe("never guessed: the words stay as they are and there is no time", () => {
  const lines = [
    "bayar server", "bayar server nanti", "bayar server segera",
    "rapat besok jam 3", "besok jam 3 rapat", "jam 3 rapat besok", "rapat jam 5", // 03:00 or 15:00
    "rapat jam 9 atau jam 10", "rapat besok atau lusa", "rapat jam 9 sampai jam 11",
    "rapat jam 3 dengan Budi besok", "besok ke pasar lalu rapat dengan tim Budi senin depan jam 4",
    "rapat besok jam 25", "rapat 31 februari", "rapat 3/4", "rapat besok jam 12 malam", // which night?
    "bayar kos bulan depan", "bayar kos akhir bulan", "beres-beres minggu ini", "istirahat minggu",
    "booking hotel 3 malam", "rapat 2 jam", "bayar kos tiap bulan", "bayar kos tiap tanggal 1", "olahraga tiap minggu",
    "minum obat tiap 2 jam", "call the bank tomorrow 9", "call the bank next month", "makan malam", "beli makan siang",
    "telepon ibu hari ini jam 9 pagi", // has passed
  ];
  for (const line of lines) test(line, () => expect(splitQuickAdd(line, NOW)).toEqual({ text: line, due: null, phrase: null }));
});

describe("a repeating one says how often and when first, never a single time", () => {
  const table: [string, string, string, string][] = [
    ["bayar kos tiap senin", "bayar kos", "weekly", at(7)],
    ["bayar kos tiap senin jam 8 malam", "bayar kos", "weekly", at(7, 20)],
    ["setiap hari jam 8 minum obat", "minum obat", "daily", at(3, 8)],
    ["minum obat tiap hari", "minum obat", "daily", at(3)],
    ["minum obat tiap malam", "minum obat", "daily", at(2, 18)],
    ["minum obat tiap jam 11", "minum obat", "daily", at(2, 11)],
    ["minum air tiap jam", "minum air", "hourly", after(60)],
    ["tiap jumat kirim laporan jam 4 sore", "kirim laporan", "weekly", at(4, 16)],
    ["stand-up every monday 9:30am", "stand-up", "weekly", at(7, 9, 30)],
    ["stretch every day 3pm", "stretch", "daily", at(2, 15)],
  ];
  for (const [line, text, every, due] of table) test(line, () => expect(splitQuickAdd(line, NOW)).toMatchObject({ text, due: null, repeat: { every, due } }));
});

describe("the command line and the Reminders window read the same words", () => {
  test("parseDue", () => {
    expect(parseDue("besok jam 9", NOW)).toBe(at(3));
    expect(parseDue("Senin depan jam 9 malam", NOW)).toBe(at(7, 21));
    expect(parseDue("dalam 2 jam", NOW)).toBe(after(120));
    expect(parseDue("sesi berikutnya", NOW)).toBe("next-session");
    expect(() => parseDue("besok jam 3", NOW)).toThrow(/cannot read due time "besok jam 3"/);
    expect(() => parseDue("hari ini jam 9 pagi", NOW)).toThrow("hari ini jam 9 pagi has already passed");
  });
});
