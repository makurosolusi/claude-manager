import { describe, expect, test } from "bun:test";
import { PAUSE, pauseWords, resumeWords } from "../src/web/lib/conversation.pause.ts";

// Pause and resume phrases of the conversation mic (T-833, T-882): short turns, "manager" or a mis-hearing of it, a pause or resume word,
// and nothing else but fillers, thanks and noise tags.

describe("pause phrases", () => {
  test.each([
    "manager jangan dengarkan", "Manager, jangan dengarkan.", "manager jeda", "Manager jeda!", "manager tunggu", "manager tunggu dulu ya",
    "manager stop dengar", "manager diam dulu", "Manager stop listening.", "manager pause", "MANAGER PAUSE", "menejer jeda", "manajer tunggu",
    "Mänager stop listening", "manejer diam dulu", "oke manager jeda", "ya sudah, manager tunggu", "Manager... jeda.", "manager jeda dulu",
    "um  Manager jangan dengar.  Oke", "*sateng*  Manager, jangan dengarkan.  Terima kasih.  Terima kasih.",
    "manager, berhenti mendengar", "manager berhenti mendengarkan", "manager stop listening", "manager berhenti dengar",
    "jangan dengar manager", "eh manager tolong berhenti mendengar dulu ya [noise] makasih",
  ])("%p pauses", (text) => expect(pauseWords(text)).toBe(true));

  test.each([
    "tolong cek build dan jangan dengarkan noise", "jeda", "tunggu", "manager", "manager tolong jeda deploy-nya sampai besok pagi ya",
    "manager tolong jangan dengar dulu kata orang itu lalu buat laporan", "kenapa manager jeda kemarin waktu deploy berjalan",
    "pause the build", "manager lanjut", "", "stop",
  ])("%p does not pause", (text) => expect(pauseWords(text)).toBe(false));

  test(`a turn over ${PAUSE.MAX_WORDS} words never pauses`, () => {
    expect(pauseWords("manager jeda " + "um ".repeat(PAUSE.MAX_WORDS))).toBe(false);
    expect(pauseWords("um um manager jeda terima kasih ya oke")).toBe(true);
  });
});

test("the name is known by its sound, also in two words", () => {
  expect([pauseWords("menejah jeda"), pauseWords("mana jer jeda"), resumeWords("maneijer lanjut")]).toEqual([true, true, true]);
  expect([pauseWords("mana jeda"), resumeWords("mana jeda"), resumeWords("mana lanjut")]).toEqual([false, false, false]);
});

test("resuming asks for the exact word: talk that only sounds like it stays unheard", () => {
  expect(["we managed, continue", "lanjut main gear", "menejah lanjut"].map(resumeWords)).toEqual([false, false, false]);
  expect(resumeWords("maneijer lanjut")).toBe(true);
});

describe("resume phrases", () => {
  test.each([
    "manager lanjut", "Manager, lanjut.", "manager dengarkan", "manager kembali", "manager resume", "Manager listen", "menejer lanjut", "manajer kembali",
    "oke manager lanjut", "um manager, lanjut. Terima kasih.", "manager lanjut dong makasih",
  ])("%p resumes", (text) => expect(resumeWords(text)).toBe(true));

  test.each(["manager jangan dengarkan", "lanjut", "manager jeda", "tolong lanjut kerjakan tugas yang kemarin itu ya", "halo"])(
    "%p does not resume", (text) => expect(resumeWords(text)).toBe(false));
});
