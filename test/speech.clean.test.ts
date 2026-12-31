import { describe, expect, test } from "bun:test";
import { cleanTranscript, loneThanks, THANKS_MIN_SPEECH_MS } from "../src/speech/speech.clean.ts";

const LONG = THANKS_MIN_SPEECH_MS + 400;
const SHORT = THANKS_MIN_SPEECH_MS - 200;

describe("cleanTranscript", () => {
  test("the owner's real turns lose the words he never said", () => {
    expect(cleanTranscript("um  Manager jangan dengar.  Oke", { speechMs: 4000 })).toBe("Manager jangan dengar.");
    expect(cleanTranscript("*sateng*  Manager, jangan dengarkan.  Terima kasih.  Terima kasih.", { speechMs: 4000 })).toBe("Manager, jangan dengarkan.");
  });

  test("a lone thanks is kept after long speech, dropped after a short clip, kept when the length is unknown", () => {
    expect(cleanTranscript("Terima kasih. Terima kasih.", { speechMs: LONG })).toBe("Terima kasih.");
    expect(cleanTranscript("Terima kasih. Terima kasih.", { speechMs: SHORT })).toBe("");
    expect(cleanTranscript("Thank you.", {})).toBe("Thank you.");
  });

  test("a thanks or filler in the middle of real words stays", () => {
    expect(cleanTranscript("Oke, terima kasih atas bantuannya ya", { speechMs: 3000 })).toBe("Oke, terima kasih atas bantuannya ya");
    expect(cleanTranscript("Cek deploy dulu, terima kasih, lalu kabari aku.", { speechMs: 3000 })).toBe("Cek deploy dulu, terima kasih, lalu kabari aku.");
    expect(cleanTranscript("Thank you for the fix. Now run the tests.", { speechMs: 3000 })).toBe("Thank you for the fix. Now run the tests.");
  });

  test("noise tags are removed anywhere", () => {
    expect(cleanTranscript("[Music] Tolong (applause) cek ♪ status *batuk* deploy.", { speechMs: 3000 })).toBe("Tolong cek status deploy.");
  });

  test("edge-only sign-offs, fillers and tags leave nothing (no message)", () => {
    for (const t of ["", "  ...  ", "[Music]", "(applause)", "um", "Hmm.", "Thanks for watching!", "Terima kasih sudah menonton.", "Sampai jumpa.", "Subtitles by the Amara.org community", "*sateng* Terima kasih."]) {
      expect(cleanTranscript(t, { speechMs: SHORT })).toBe("");
    }
  });

  test("sign-offs and short answers at the edges go; a lone short answer stays", () => {
    expect(cleanTranscript("Thank you. Lanjutkan deploy. Thanks for watching.", { speechMs: 3000 })).toBe("Lanjutkan deploy.");
    expect(cleanTranscript("Ya. Cek log terakhir. Ya.", { speechMs: 3000 })).toBe("Cek log terakhir.");
    expect(cleanTranscript("Cek dulu ya", { speechMs: 3000 })).toBe("Cek dulu ya");
    expect(cleanTranscript("Ya.", { speechMs: SHORT })).toBe("Ya.");
    expect(cleanTranscript("Lanjut. Lanjut.", { speechMs: 3000 })).toBe("Lanjut.");
  });

  test("keepEdges: a part of a meeting keeps the answers around other words", () => {
    const keep = (text: string, speechMs = 36_000) => cleanTranscript(text, { speechMs, keepEdges: true });
    for (const t of ["Ya. Kita rilis Jumat. Oke.", "Jadi rilis Jumat? Ya. Ya.", "Terima kasih. Lanjut ke anggaran. Terima kasih.", "um kita mulai. Sampai jumpa."]) expect(keep(t)).toBe(t);
    expect(keep("[Music] Rilis Jumat? *batuk* Ya.")).toBe("Rilis Jumat? Ya.");
  });

  test("keepEdges: a part with nothing but phantom sentences or sounds is still empty; a lone answer stays", () => {
    const keep = (text: string, speechMs = 36_000) => cleanTranscript(text, { speechMs, keepEdges: true });
    for (const t of ["Terima kasih telah menonton.", "Terima kasih telah menonton. Sampai jumpa.", "Subtitles by the Amara.org community", "Thanks for watching!", "Hmm. um", "[Music]"]) expect(keep(t)).toBe("");
    expect(keep("Ya.")).toBe("Ya.");
    expect(keep("Ya. Terima kasih telah menonton.")).toBe("Ya.");
    expect(keep("Terima kasih.")).toBe("Terima kasih.");
    expect(keep("Terima kasih.", SHORT)).toBe("");
  });

  test("a short spoken command over a reply survives cleaning, even after a very short clip", () => {
    for (const cmd of ["stop", "Stop.", "tunggu", "Tunggu!", "berhenti", "Berhenti.", "sebentar", "Sebentar."]) {
      expect(cleanTranscript(cmd, { speechMs: 200 })).toBe(cmd);
    }
    expect(cleanTranscript("eh manager", { speechMs: 200 })).toBe("manager"); // the filler at the edge goes, the address stays
    expect(cleanTranscript("Eh, tunggu.", { speechMs: 200 })).toBe("tunggu.");
    expect(cleanTranscript("Stop. Terima kasih.", { speechMs: 200 })).toBe("Stop.");
  });
});

describe("loneThanks", () => {
  test.each(["Terima kasih.", "TERIMA KASIH…", "Terima kasih. Terima kasih.", "Terima kasih telah menonton!", "Terima kasih sudah menyaksikan.",
    "Thank you.", "Thanks for watching!", "Makasih."])("%p is nothing but a thanks", (text) => expect(loneThanks(text)).toBe(true));
  test.each(["", "Terima.", "Terima paketnya", "Terima kasih banyak ya", "Oke, terima kasih.", "Terima kasih, buka Safari.", "Buka Safari. Terima kasih.", "Ya.",
    "Sampai jumpa."])("%p is not", (text) => expect(loneThanks(text)).toBe(false));
});
