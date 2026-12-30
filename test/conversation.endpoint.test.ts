import { describe, expect, test } from "bun:test";
import { endSilenceOf, looksComplete, soundsOpen } from "../src/web/lib/conversation.endpoint.ts";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { CONV, countdownOf } from "../src/web/lib/conversation.vad.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { advance, fx, LOUD, M, QUIET, useConversationFakes } from "./conversation.harness.ts";

// T-827: a pause after a finished sentence sends the owner's turn after CONV.QUICK_SILENCE_MS; otherwise the full CONV.END_SILENCE_MS.

useConversationFakes();

describe("a finished sentence", () => {
  test.each([
    // complete: a closing "?" or "!", or a closing word or phrase (a trailing ".", "…" or "," is ignored)
    ["sudah selesai belum?", true], ["Mantap!", true], ["deploy sekarang ya", true], ["bisa kan.", true], ["cepetan dong", true],
    ["oke", true], ["Sudah.", true], ["udah", true], ["Siap.", true], ["makasih", true], ["Terima kasih.", true], ["Tolong cek ya.", true],
    ["itu saja.", true], ["Gitu aja", true], ["selesai", true], ["Thanks.", true], ["run the tests please", true], ["What is the status?", true],
    ["OK,", true], ["oke…", true],
    // incomplete: a Whisper full stop on a partial thought, a clause with no closing word, a connector or filler last, or nothing
    ["saya mau cek.", false], ["Tolong cek build-nya.", false], ["restart the worker now.", false], ["coba jalankan lagi testnya", false],
    ["cek build dan", false], ["lalu", false], ["saya mau yang", false], ["jalankan test untuk", false], ["karena", false],
    ["bagus tapi", false], ["kalau gagal", false], ["pakai ini atau", false], ["eh", false], ["jadi em", false], ["Hmm.", false],
    ["deploy it and", false], ["fix the bug then", false], ["I think but", false], ["so?", false], ["send it to", false],
    ["because", false], ["open the", false], ["a lot of", false], ["start with", false], ["fix the build,", false], ["and then...", false],
    ["deploy", false], ["", false], ["  ", false], ["Jadi.", false], ["UM", false], ["kasih", false],
  ])("%p -> %p", (text, want) => expect(looksComplete(text)).toBe(want));
});

describe("words a sentence cannot end on", () => {
  test.each([
    ["", true], ["  ", true], ["?!", true], ["eh", true], ["buka Safari lalu", true], ["Tolong buka.", true], ["KLIK,", true], ["tekan", true], ["ketik", true],
    ["cari", true], ["pilih", true], ["isi", true], ["open", true], ["click", true], ["press", true], ["type", true], ["search", true], ["find", true],
    ["select!", true],
    ["buka Safari", false], ["buka Safari lalu cari resep soto", false], ["deploy", false], ["pencarian", false], ["mode gelap.", false],
  ])("%p -> %p", (text, want) => expect(soundsOpen(text)).toBe(want));
});

describe("the pause that ends the turn", () => {
  test("complete and fresh: short; incomplete, stale or none: full", () => {
    expect(endSilenceOf("run the tests please.", 1000, 1000)).toBe(CONV.QUICK_SILENCE_MS);
    expect(endSilenceOf("run the tests please.", 3000, 1000)).toBe(CONV.QUICK_SILENCE_MS); // came after the speech ended
    expect(endSilenceOf("run the tests please.", 1000, 1000 + CONV.LIVE_STALE_MS)).toBe(CONV.QUICK_SILENCE_MS);
    expect(endSilenceOf("run the tests please.", 1000, 1001 + CONV.LIVE_STALE_MS)).toBe(CONV.END_SILENCE_MS);
    expect(endSilenceOf("run the tests and", 1000, 1000)).toBe(CONV.END_SILENCE_MS);
    expect(endSilenceOf("", null, 1000)).toBe(CONV.END_SILENCE_MS);
  });

  test("the countdown shows the time left of the pause that applies", () => {
    expect(countdownOf(600, CONV.QUICK_SILENCE_MS)).toBe(1);
    expect(countdownOf(600)).toBe(3);
    expect(countdownOf(100, CONV.QUICK_SILENCE_MS)).toBeNull();
  });
});

describe("the conversation loop sends sooner after a finished sentence", () => {
  /** A conversation with live words from the host's previews (no line for live words in the fakes). */
  async function talk() {
    resetLiveOptions();
    fx.liveHere = "ready";
    const sent: string[] = [];
    const pauses: (number | null)[] = [];
    const c = createConversation({ managerId: M, send: async (t) => { sent.push(t); return true; }, working: () => false, onState: () => {},
      onNote: () => {}, onLive: () => {}, onPause: (n) => pauses.push(n) });
    c.start();
    await advance(0);
    /** Loud for `ms`, one recorder chunk a second, so the preview has audio to send. */
    const speakFor = async (ms: number) => {
      fx.level = LOUD;
      for (let t = 0; t < ms; t += 500) { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(500); }
      fx.level = QUIET;
    };
    return { c, sent, pauses, speakFor };
  }

  test("complete live words: sent after the short pause, counting down from 1", async () => {
    const h = await talk();
    fx.transcript = "Run the tests please.";
    await h.speakFor(CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 500);
    await advance(CONV.QUICK_SILENCE_MS - 200);
    expect(h.sent).toEqual([]);
    expect(h.pauses).toContain(1);
    await advance(300);
    expect(h.sent).toEqual(["Run the tests please."]);
    expect(h.pauses).not.toContain(3);
    h.c.stop(null);
  });

  test("incomplete live words: the full pause", async () => {
    const h = await talk();
    fx.transcript = "Run the tests and";
    await h.speakFor(CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 500);
    await advance(CONV.END_SILENCE_MS - 200);
    expect(h.sent).toEqual([]);
    expect(h.pauses).toContain(3);
    await advance(300);
    expect(h.sent).toEqual(["Run the tests and"]);
    h.c.stop(null);
  });

  test("stale live words (the owner talked on after them): the full pause", async () => {
    const h = await talk();
    fx.transcript = "Run the tests please?";
    await h.speakFor(CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 500); // the first preview came
    let release = () => {};
    fx.transcribeGate = new Promise<void>((r) => { release = r; }); // later previews never answer
    await h.speakFor(CONV.LIVE_STALE_MS + 500);
    await advance(CONV.END_SILENCE_MS - 200);
    expect(h.sent).toEqual([]);
    expect(h.pauses).toContain(3);
    await advance(300);
    fx.transcribeGate = null;
    release();
    await advance(0);
    expect(h.sent).toEqual(["Run the tests please?"]);
    h.c.stop(null);
  });

  test("more speech cancels the short pause", async () => {
    const h = await talk();
    fx.transcript = "Run the tests please?";
    await h.speakFor(CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 500);
    await advance(CONV.QUICK_SILENCE_MS - 400);
    expect(h.pauses.at(-1)).toBe(1);
    await h.speakFor(500);
    expect(h.pauses.at(-1)).toBeNull();
    await advance(CONV.QUICK_SILENCE_MS - 400);
    expect(h.sent).toEqual([]);
    await advance(500);
    expect(h.sent).toEqual(["Run the tests please?"]);
    h.c.stop(null);
  });
});
