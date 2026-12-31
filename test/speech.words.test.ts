import { describe, expect, test } from "bun:test";
import { spokenWords } from "../src/speech/speech.words.ts";

/** Written, then what `id` and `en` say (null: not asked). */
type Row = [string, string | null, string | null];

const ROWS: Record<string, Row[]> = {
  shortcut: [
    ["Control+Option+K", "kontrol option ka", "Control Option K"],
    ["⌃⌥K", "kontrol option ka", "Control Option K"],
    ["Cmd+Shift+S", "command shift es", "Command Shift S"],
    ["Ctrl+C", "kontrol ce", "Control C"],
  ],
  date: [
    ["2026-12-31", "tiga puluh satu Desember dua ribu dua puluh enam", "December thirty-first, twenty twenty-six"],
    ["31/12/2026", "tiga puluh satu Desember dua ribu dua puluh enam", "thirty-one, twelve, twenty twenty-six"],
  ],
  money: [
    ["Rp1.250.000", "satu juta dua ratus lima puluh ribu rupiah", null],
    ["Rp 1.250.000,00", "satu juta dua ratus lima puluh ribu rupiah", null],
    ["Rp1,250,000", null, "one million two hundred fifty thousand rupiah"],
    ["Rp2,5 juta", "dua koma lima juta rupiah", null],
    ["Rp2.5 juta", null, "two point five million rupiah"],
    ["Rp15.000/bulan", "lima belas ribu rupiah per bulan", null],
    ["Rp15,000/month", null, "fifteen thousand rupiah per month"],
    ["$20", "dua puluh dolar", "twenty dollars"],
    ["US$ 20", "dua puluh dolar", "twenty dollars"],
    ["20 USD", "dua puluh dolar", "twenty dollars"],
    ["$0.05", "nol koma nol lima dolar", "zero point zero five dollars"],
    ["€5", "lima euro", "five euros"],
    ["$1", "satu dolar", "one dollar"],
  ],
  version: [
    ["3.37.0", "tiga titik tiga puluh tujuh titik nol", "three point thirty-seven point zero"],
    ["v3.36", "versi tiga titik tiga puluh enam", "version three point thirty-six"],
    ["versi 3.36", "versi tiga titik tiga puluh enam", null],
    ["macOS 15.6.1", "mek o es lima belas titik enam titik satu", "macOS fifteen point six point one"],
  ],
  time: [
    ["pukul 08.30", "pukul delapan tiga puluh", null],
    ["08:30", "pukul delapan tiga puluh", "eight thirty"],
    ["pukul 07.05", "pukul tujuh lewat lima", null],
    ["07:05", null, "seven oh five"],
    ["pukul 08.00", "pukul delapan", null],
    ["08:00", null, "eight o'clock"],
    ["sekitar 08.30", "sekitar pukul delapan tiga puluh", null],
    ["about 08.30", null, "about eight thirty"],
    ["09.00–10.30", "pukul sembilan sampai sepuluh tiga puluh", "nine o'clock to ten thirty"],
  ],
  range: [
    ["12–15 menit", "dua belas sampai lima belas menit", null],
    ["12-15 minutes", null, "twelve to fifteen minutes"],
    ["2-3 hari", "dua sampai tiga hari", null],
    ["0,5–1,2 detik", "nol koma lima sampai satu koma dua detik", null],
  ],
  percent: [
    ["99,5%", "sembilan puluh sembilan koma lima persen", null],
    ["99.5%", "sembilan puluh sembilan koma lima persen", "ninety-nine point five percent"],
  ],
  unit: [
    ["286 ms", "dua ratus delapan puluh enam milidetik", "two hundred eighty-six milliseconds"],
    ["8 Mbit/s", "delapan megabit per detik", "eight megabits per second"],
    ["17 MB", "tujuh belas megabait", "seventeen megabytes"],
    ["60 fps", "enam puluh frame per detik", "sixty frames per second"],
    ["390 px", "tiga ratus sembilan puluh piksel", "three hundred ninety pixels"],
    ["20°C", "dua puluh derajat selsius", "twenty degrees Celsius"],
    ["1.5 detik", "satu koma lima detik", null],
  ],
  times: [
    ["3x", "tiga kali", "three times"],
    ["3×", "tiga kali", "three times"],
    ["1440×900", "seribu empat ratus empat puluh kali sembilan ratus", "one thousand four hundred forty by nine hundred"],
    ["2 × 3", "dua kali tiga", "two by three"],
  ],
  ordinal: [
    ["ke-1", "pertama", null],
    ["ke-2", "kedua", null],
    ["ke-12", "kedua belas", null],
    ["1st 2nd 12th 21st", null, "first second twelfth twenty-first"],
  ],
  fraction: [
    ["1/2", "setengah", "one half"],
    ["1/4", "seperempat", "one quarter"],
    ["3/4", "tiga perempat", "three quarters"],
    ["8/10", "delapan dari sepuluh", "eight out of ten"],
    ["24/7", "dua puluh empat tujuh", "twenty-four seven"],
  ],
  phone: [
    ["0812-3456-7890", "nol delapan satu dua, tiga empat lima enam, tujuh delapan sembilan nol", "zero eight one two, three four five six, seven eight nine zero"],
    ["+62 812 3456 7890", "plus enam dua, delapan satu dua, tiga empat lima enam, tujuh delapan sembilan nol", null],
    ["007", "nol nol tujuh", "zero zero seven"],
    ["1234567890123456", "satu dua tiga empat lima enam tujuh delapan sembilan nol satu dua tiga empat lima enam", null],
  ],
  decimal: [
    ["0,3", "nol koma tiga", null],
    ["3,14", "tiga koma satu empat", null],
    ["3.14", null, "three point one four"],
  ],
  whole: [
    ["4.847", "empat ribu delapan ratus empat puluh tujuh", null],
    ["4,847", null, "four thousand eight hundred forty-seven"],
    ["10000", "sepuluh ribu", "ten thousand"],
    ["-5", "minus lima", "minus five"],
    ["2026", "dua ribu dua puluh enam", "twenty twenty-six"],
    ["11 100 1000 1000000", "sebelas seratus seribu satu juta", null],
  ],
  lettered: [
    ["M1", "em satu", "M one"],
    ["A4", "a empat", "A four"],
    ["5G", "lima ge", "five G"],
    ["1080p", "seribu delapan puluh pe", "one thousand eighty p"],
  ],
  signs: [
    ["A → B", "A, B", "A, B"],
    ["286 → 120", "dua ratus delapan puluh enam menjadi seratus dua puluh", "two hundred eighty-six to one hundred twenty"],
    ["<50", "kurang dari lima puluh", "less than fifty"],
    [">50", "lebih dari lima puluh", "more than fifty"],
    ["≥3", "minimal tiga", "at least three"],
    ["≤3", "maksimal tiga", "at most three"],
    ["~5", "sekitar lima", "about five"],
    ["±5", "kurang lebih lima", "plus or minus five"],
    ["a & b", "a dan b", "a and b"],
    ["a = b", "a sama dengan b", "a equals b"],
    ["3+4", "tiga tambah empat", "three plus four"],
    ["+5", "plus lima", "plus five"],
    ["C++", "ce plus plus", "C plus plus"],
    ["Windows/Linux", "Windows, Linux", "Windows, Linux"],
    ["dan/atau", "dan atau", null],
    ["and/or", null, "and or"],
    ["s/d", "sampai dengan", null],
    ["satu — dua - tiga (empat) › lima • enam; tujuh", "satu, dua, tiga, empat, lima, enam, tujuh", null],
    ["Sudah (semua).", "Sudah, semua.", "Sudah, semua."],
    ["Selesai 🎉. # @budi", "Selesai. budi", "Selesai. budi"],
  ],
  short: [
    ["a, dll.", "a, dan lain-lain.", null],
    ["dsb. dst. yg dgn utk tsb", "dan sebagainya dan seterusnya yang dengan untuk tersebut", null],
    ["hlm. 5, no. 5, A vs B, mis. ini", "halaman lima, nomor lima, A versus B, misalnya ini", null],
    ["e.g. this, i.e. that, etc.", null, "for example this, that is that, et cetera."],
    ["A vs B, no. 5", null, "A versus B, number five"],
  ],
  capitals: [
    ["API UI URL AI QA", "a pi ai yu ai yu ar el e ai kiu e", "API UI URL AI QA"],
    ["HP KTP BRI DPR WIB", "ha pe ka te pe be er i de pe er we i be", "HP KTP BRI DPR WIB"],
    ["BUKAN WITA README", "BUKAN WITA README", "BUKAN WITA README"],
  ],
  english: [["tab, tabs, TAB, Mac, iMac, Wi-Fi, bug, office", "teb, tebs, teb, mek, ai mek, wai fai, bug, office", "tab, tabs, TAB, Mac, iMac, Wi-Fi, bug, office"]],
  amounts: [
    ["1.5 jam", "satu koma lima jam", null],
    ["pukul 08.30 hari ini", "pukul delapan tiga puluh hari ini", null],
    ["macOS 15.6", "mek o es lima belas titik enam", null],
    ["naik +5", "naik plus lima", "naik plus five"],
  ],
};

const SENTENCES: [string, string, string][] = [
  ["id", "Perkiraan bisa Anda coba tetap sekitar pukul 08.30. Uji Control+Option+K masih menunggu \"Ya\" Anda di kartu Mac.", "Perkiraan bisa Anda coba tetap sekitar pukul delapan tiga puluh. Uji kontrol option ka masih menunggu \"Ya\" Anda di kartu mek."],
  ["id", "Versi 3.37.0 selesai 12–15 menit lagi, 99,5% lulus.", "Versi tiga titik tiga puluh tujuh titik nol selesai dua belas sampai lima belas menit lagi, sembilan puluh sembilan koma lima persen lulus."],
  ["id", "File kedua: 452 → 448 ms (8 Mbit/s).", "File kedua: empat ratus lima puluh dua menjadi empat ratus empat puluh delapan milidetik, delapan megabit per detik."],
  ["en", "Version 3.37.0 is ready at 8:30, about $20/month.", "Version three point thirty-seven point zero is ready at eight thirty, about twenty dollars per month."],
  ["id", "Halo Malik, semuanya sudah selesai.", "Halo Malik, semuanya sudah selesai."],
  ["fr", "Il est 8:30", "Il est 8:30"],
];

const LEFT = /[\d+/&%=→~≈×<>≥≤±#@°$€£⌘⌥⌃⇧•›\u0001\u0002]|,\s*[,.!?]/;

describe("spokenWords", () => {
  for (const [name, rows] of Object.entries(ROWS)) {
    test(name, () => {
      for (const [written, id, en] of rows) {
        for (const [lang, want] of [["id", id], ["en", en]] as const) {
          if (want === null) continue;
          const got = spokenWords(written, lang);
          expect([written, lang, got]).toEqual([written, lang, want]);
          expect(got).not.toMatch(LEFT);
          expect(spokenWords(got, lang)).toBe(got);
        }
      }
    });
  }

  test("whole sentences, and the same again", () => {
    for (const [lang, written, want] of SENTENCES) {
      expect(spokenWords(written, lang)).toBe(want);
      expect(spokenWords(want, lang)).toBe(want);
    }
  });

  test("language tags: region and ms count, others are left alone", () => {
    expect(spokenWords("5", "id-ID")).toBe("lima");
    expect(spokenWords("5", "en-US")).toBe("five");
    expect(spokenWords("5", "ms")).toBe("lima");
    expect(spokenWords("5 → 6", "ja")).toBe("5 → 6");
  });

  test("empty and only signs say nothing", () => {
    for (const lang of ["id", "en"]) {
      expect(spokenWords("", lang)).toBe("");
      expect(spokenWords("→ —", lang).trim()).toBe("");
    }
  });

  test("5,000 characters of mixed text are quick", () => {
    const text = "Versi 3.37.0 pukul 08.30: Rp1.250.000, 12–15 ms (API) → 99,5% & $20. ".repeat(80).slice(0, 5_000);
    spokenWords(text, "id");
    const start = performance.now();
    spokenWords(text, "id");
    expect(performance.now() - start).toBeLessThan(20);
  });
});
