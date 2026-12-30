import { describe, expect, test } from "bun:test";
import { addsNothing, callsName, gateOf, replaces, sameWords, sendsIt, type Judged, type Voice } from "../src/web/lib/conversation.gate.ts";

// T-2469: which spoken words are sent, held back or dropped.

const VOICES: Voice[] = ["his", "other", "agent", "sound", "unsure"];
const JUDGED: Judged[] = ["pass", "hold", "late", "busy", "none"];
const BOOL = [false, true];
const ALL = VOICES.flatMap((voice) => JUDGED.flatMap((judged) => BOOL.flatMap((named) => BOOL.map((other) => ({ voice, judged, named, other })))));

describe("gateOf", () => {
  test("a press sends whatever else is true", () => {
    for (const i of ALL) expect(gateOf({ ...i, pressed: true })).toBe("send");
  });

  test("the whole table without a press", () => {
    for (const i of ALL) {
      const unjudged = i.judged === "late" || i.judged === "none";
      const want = i.voice === "agent" || i.voice === "sound" ? "drop"
        : i.voice === "other" ? "hold"
        : i.named ? "send"
        : i.judged === "hold" || i.judged === "busy" || (unjudged && i.other) ? "hold" : "send";
      expect({ ...i, out: gateOf({ ...i, pressed: false }) }).toEqual({ ...i, out: want });
    }
  });
});

describe("callsName", () => {
  test.each([
    ["Amel, buka Safari", "Amel", true],
    ["buka safari dong amel", "Amel", true],
    ["Amél! buka Safari.", "amel", true],
    ["Amel Dua buka Safari", "Amel Dua", true],
    ["kemarin aku ketemu Amel di kantor", "Amel", false],
    ["Manajer, cek emailnya", null, true],
    ["menejer cek email", "Amel", true],
    ["Manager", null, true],
    ["dia itu manager", "Amel", false],
    ["Amel buka Safari", null, false],
    ["Amelia buka Safari", "Amel", false],
    ["", "Amel", false],
    ["...", "", false],
  ] as const)("%p with name %p is %p", (text, name, want) => {
    expect(callsName(text, name)).toBe(want);
  });
});

describe("sendsIt", () => {
  test.each(["kirim", "Iya, kirim.", "kirim saja", "kirim aja", "kirimkan", "buat kamu", "untuk kamu", "send", "Send it!", "for you", "that was for you", "oke yang tadi kirim aja", "yes, ok, send it", "yang itu buat kamu", "itu untuk kamu"])("%p sends", (text) => {
    expect(sendsIt(text)).toBe(true);
  });
  test.each(["kirim laporannya ke bos", "send it to Budi", "iya", "yang tadi", "", "jangan kirim", "okekirim"])("%p does not", (text) => {
    expect(sendsIt(text)).toBe(false);
  });
});

describe("replaces", () => {
  test.each([
    ["Tolong cek laporan.", "tolong cek laporan", true],
    ["halo", "halo", true],
    ["jangan jalankan testnya", "Jalankan testnya.", true],
    ["tolong buka safari di mac", "tolong buka safari di mak", true],
    ["jalankan testnya", "jangan jalankan testnya", false],
    ["halooo semua", "halo", false],
    ["tolong tutup pintu", "tolong cek laporan", false],
    ["Kirim.", "halo", false],
  ] as const)("%p with %p held: %p", (text, held, want) => {
    expect(replaces(text, held)).toBe(want);
  });
});

describe("addsNothing", () => {
  test.each([
    ["Kirim laporan, ke Budi.", "kirim laporan ke budi", true],
    ["Iya, kirim.", "kirim laporan ke Budi", true],
    ["jangan kirim laporan ke Budi", "kirim laporan ke Budi", false],
    ["kirim laporan bulanan ke Andi", "kirim laporan bulanan ke Budi", false],
    ["ke Budi kirim laporan", "kirim laporan ke Budi", false],
    ["...", "", false],
  ] as const)("%p with %p held: %p", (text, held, want) => {
    expect(addsNothing(text, held)).toBe(want);
  });
});

describe("sameWords", () => {
  test.each([
    ["Buka Safari.", "buka safari", true],
    ["buka safari", "buka mail", false],
    ["safari", "safari dong", false],
    ["tolong buka safari di mac", "tolong buka safari di mak", true],
    ["tolong buka safari di mac", "tolong tutup mail di mac", false],
    ["ya ya ya", "ya tutup pintu", false],
    ["buka safari dong", "buka safari dong lalu cari tiket ke Bali", false],
    ["", "", false],
  ] as const)("%p and %p: %p", (a, b, want) => {
    expect(sameWords(a, b)).toBe(want);
    expect(sameWords(b, a)).toBe(want);
  });
});
