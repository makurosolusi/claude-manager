import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { SAY } from "../src/speech/speech.listen.ts";
import { FALLBACK_VOICES, VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { EXPLICIT_PER_HOUR, genderOfMatch, GREET_SPEECH, NO_TELEGRAM_WHY, SAMPLES_GAP_MS } from "../src/voice/voice.explicit.ts";
import { SPOKEN_MS_PER_CHAR } from "../src/voice/voice.floor.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import type { BrowserClip } from "../src/voice/voice.types.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

const SECRET = "vault-value-123456";

function rig(settings: Partial<VoiceSettings> = {}) {
  const r = {
    t: 1_000_000_000,
    token: "" as string | null,
    canPlay: true,
    locked: false as boolean | null,
    viewed: false,
    speech: [] as { input: string; voice: string }[],
    played: 0,
    clips: [] as string[],
    clipOwners: [] as (string | undefined)[],
    frames: [] as BrowserClip[],
    ttsStatus: 200,
    modelRuns: 0,
    notes: [] as string[],
    noteWhy: null as string | null,
    /** Speech calls running now, the most at once, and an optional hold: the status a call answers once it settles. */
    inFlight: 0,
    maxInFlight: 0,
    hold: null as null | ((input: string) => Promise<number>),
  };
  const fetchFake = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    r.speech.push({ input: body.input, voice: body.voice });
    r.maxInFlight = Math.max(r.maxInFlight, ++r.inFlight);
    try {
      const status = r.hold ? await r.hold(body.input) : r.ttsStatus;
      return status === 200 ? new Response(new Uint8Array([1, 2, 3])) : new Response("x", { status });
    } finally {
      r.inFlight--;
    }
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, enabled: false, ...settings }),
    token: async () => r.token,
    lang: () => "id",
    quiet: () => true, // speech on request ignores quiet hours
    telegram: { ownerActiveAt: () => null, speakNote: async (text) => (r.notes.push(text), r.noteWhy) },
    toBrowser: (c) => void (r.clips.push(c.text), r.clipOwners.push(c.managerId), r.frames.push(c)),
    nameOf: () => "Mgr",
    isChat: () => true,
    notice: () => {},
    withdraw: () => {},
    log: () => {},
    now: () => r.t,
    claudeBin: "claude",
    model: "haiku",
    volume: () => 0.5,
    timing: { retryMs: 0, floorStepMs: 2 },
    fetch: fetchFake,
    speech: { builtIn: null, files: fakeFiles() },
    run: async () => (r.modelRuns++, { code: 1, stdout: "", stderr: "no model in tests" }),
    probe: async () => ({ hidIdleMs: 0, locked: r.locked, mediaAwake: false, viewed: r.viewed }),
    play: async () => void r.played++,
    canPlay: () => r.canPlay,
    secrets: async () => [SECRET],
  });
  return Object.assign(r, { host, x: host.explicit! });
}

describe("speak", () => {
  test("web: the browser clip carries the managerId, and none when it is not given", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    await h.x.speak("Kabar satu.", "web", { managerId: "m1" });
    await h.x.speak("Kabar dua.", "web");
    expect(h.clipOwners).toEqual(["m1", undefined]);
  });
  test("web: stopping a manager's voice also stops its `speak` clip while that probably plays, and no other manager's", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    const stops = () => h.frames.filter((f) => f.stop).length;
    await h.x.speak("Kabar satu.", "web", { managerId: "m1" });
    expect(h.x.stopReply("he wrote", "m2")).toBe(false);
    expect(stops()).toBe(0);
    expect(h.x.stopReply("he wrote", "m1")).toBe(true);
    expect(stops()).toBe(1);
    expect(h.x.stopReply("he wrote", "m1")).toBe(false); // stopped already
    await h.x.speak("Kabar satu.", "web", { managerId: "m1" });
    h.t += "Kabar satu.".length * SPOKEN_MS_PER_CHAR; // heard out
    expect(h.x.stopReply("he wrote", "m1")).toBe(false);
    expect(stops()).toBe(1);
  });
  test("web: a ready tab gets the clip, masked, even in quiet hours with the voice off, and outside the notices' hourly count", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    const r = await h.x.speak(`Tokennya ${SECRET} sudah diganti.`, "web");
    expect(r).toEqual({ spoken: true, where: "browser" });
    expect(h.clips).toHaveLength(1);
    expect(h.speech[0]!.input).not.toContain(SECRET);
    expect((await h.host.handlers["voice.status"]()).spokenThisHour).toBe(0);
  });

  test("web without a tab: this Mac when it can play and is unlocked, else nothing with a reason", async () => {
    const h = rig();
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: true, where: "computer" });
    expect(h.played).toBe(1);
    h.locked = true;
    const r = await h.x.speak("Halo lagi.", "web");
    expect(r.spoken).toBe(false);
    expect(r.why).toContain("can play sound");
  });

  test("telegram: one masked voice note, which checks by itself whether this computer can speak; nothing plays here", async () => {
    const h = rig();
    h.token = null;
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    expect(await h.x.speak(`Tokennya **${SECRET}** sudah diganti.`, "telegram")).toEqual({ spoken: true, where: "telegram" });
    expect(h.notes).toHaveLength(1);
    expect(h.notes[0]).not.toContain(SECRET);
    expect(h.notes[0]).not.toContain("*");
    expect(h.clips).toHaveLength(0);
    expect(h.played).toBe(0);
  });

  test("telegram: a note that is not sent says why", async () => {
    const h = rig();
    h.noteWhy = "no voice today";
    expect(await h.x.speak("Halo.", "telegram")).toEqual({ spoken: false, where: null, why: "no voice today" });
  });

  test("telegram: samples stay refused there", async () => {
    const h = rig();
    expect(await h.x.samples("telegram")).toEqual({ samples: [], where: null, why: NO_TELEGRAM_WHY });
    expect(h.notes).toHaveLength(0);
    expect(h.speech).toHaveLength(0);
    expect(h.clips).toHaveLength(0);
    expect(h.played).toBe(0);
  });

  test("nothing here can speak: not spoken, and the reason is one plain sentence", async () => {
    const h = rig();
    h.token = null;
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: false, where: null, why: SAY.cantHere });
    expect(await h.x.voices()).toEqual([]);
  });

  test(`at most ${EXPLICIT_PER_HOUR} per hour across the host`, async () => {
    const h = rig();
    for (let i = 0; i < EXPLICIT_PER_HOUR; i++) expect((await h.x.speak(`Kabar ${i}.`, "web")).spoken).toBe(true);
    expect((await h.x.speak("Satu lagi.", "web")).why).toContain("hourly");
    h.t += 3_600_000;
    expect((await h.x.speak("Jam baru.", "web")).spoken).toBe(true);
  });

});

describe("an open dashboard page reads it, before this Mac", () => {
  const OFF_WHY = "voice is off in the open dashboard page";
  const pagesOf = (h: ReturnType<typeof rig>) => (open: unknown, on: unknown) => h.host.handlers["voice.pages"]({ open, on });
  const heard = (h: ReturnType<typeof rig>) => ({ page: h.clips.length, mac: h.played });

  test("1 and 2. never clicked, or hidden for ten minutes: the page gets it", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: false });
    await pagesOf(h)(1, 1);
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: true, where: "browser" });
    for (let min = 0; min < 10; min++) { h.t += 60_000; await pagesOf(h)(1, 1); }
    expect(await h.x.speak("Halo lagi.", "web")).toEqual({ spoken: true, where: "browser" });
    expect(heard(h)).toEqual({ page: 2, mac: 0 });
  });

  test("3. the page was closed: this Mac, also when that page could play a moment ago", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    await pagesOf(h)(1, 1);
    await pagesOf(h)(0, 0);
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: true, where: "computer" });
    expect(heard(h)).toEqual({ page: 0, mac: 1 });
  });

  test("4. no page, and this Mac's screen is watched from elsewhere: nothing plays, with the reason", async () => {
    const h = rig();
    h.viewed = true;
    expect(await h.x.speak("Halo.", "web")).toMatchObject({ spoken: false, where: null, why: expect.stringContaining("can play sound") });
    expect(heard(h)).toEqual({ page: 0, mac: 0 });
  });

  test("5. voice is off in the only page: nothing plays anywhere, though it could play a moment ago", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    await pagesOf(h)(1, 0);
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: false, where: null, why: OFF_WHY });
    expect(heard(h)).toEqual({ page: 0, mac: 0 });
  });

  test("6. one page off and one on: the page", async () => {
    const h = rig();
    await pagesOf(h)(2, 1);
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: true, where: "browser" });
  });

  test("8. the dashboard server fell silent: after two and a half minutes this Mac speaks again", async () => {
    const h = rig();
    await pagesOf(h)(1, 1);
    h.t += 149_999;
    expect((await h.x.speak("Halo.", "web")).where).toBe("browser");
    h.t += 1;
    expect((await h.x.speak("Halo.", "web")).where).toBe("computer");
  });

  test("9. a Telegram voice note stays one", async () => {
    const h = rig();
    await pagesOf(h)(1, 1);
    expect(await h.x.speak("Halo.", "telegram")).toEqual({ spoken: true, where: "telegram" });
    expect(heard(h)).toEqual({ page: 0, mac: 0 });
  });

  test.each([[undefined, undefined], [-1, -1], [1.5, 1.5], ["1", "1"], [NaN, Infinity], [null, {}]])("10. %p pages, %p with voice on: none", async (open, on) => {
    const h = rig();
    expect(await pagesOf(h)(open, on)).toEqual({});
    expect((await h.x.speak("Halo.", "web")).where).toBe("computer");
  });
  test("10. no args at all: the host goes on", async () => {
    const h = rig();
    expect(await h.host.handlers["voice.pages"](undefined as never)).toEqual({});
    expect((await h.x.speak("Halo.", "web")).where).toBe("computer");
  });

  test("13. the page's first key press opens its sound only after the turn chose its place: every clip goes to the page", async () => {
    const h = rig();
    await pagesOf(h)(1, 1);
    await h.host.handlers["voice.seen"]({ visible: true, audio: false });
    const s = h.x.openReply("web", "m1");
    s.say("Kalimat pertama.");
    for (let i = 0; h.clips.length === 0 && i < 200; i++) await Bun.sleep(2);
    h.t += 1000;
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    s.say("Kalimat kedua.");
    s.end();
    await s.done;
    expect(h.clips.filter(Boolean)).toEqual(["Kalimat pertama.", "Kalimat kedua."]);
    expect(h.played).toBe(0);
  });
});

describe("openReply (streamed spoken replies)", () => {
  const tab = async (h: ReturnType<typeof rig>) => void (await h.host.handlers["voice.seen"]({ visible: true, audio: true }));

  test("chunks become ordered clips of one turn, then the end frame; no model run", async () => {
    const h = rig();
    await tab(h);
    const s = h.x.openReply("web", "m1");
    s.say("Saya cek dulu ya.");
    s.say("Hasilnya **aman**, lihat `src/a.ts`.");
    s.end();
    expect(await s.done).toEqual({ spoken: true, where: "browser" });
    expect(h.speech.map((x) => x.input)).toEqual(["Saya cek dulu ya.", "Hasilnya aman, lihat."]);
    expect(h.frames.map((f) => [f.seq, f.text, f.end ?? false, f.managerId])).toEqual([[0, "Saya cek dulu ya.", false, "m1"], [1, "Hasilnya aman, lihat.", false, "m1"], [2, "", true, "m1"]]);
    expect(new Set(h.frames.map((f) => f.turn)).size).toBe(1);
    expect(h.frames[0]!.turn).toBeTruthy();
    expect(h.modelRuns).toBe(0);
  });

  test("two turns have different turn ids", async () => {
    const h = rig();
    await tab(h);
    for (const t of ["Satu.", "Dua."]) {
      const s = h.x.openReply("web", "m1");
      s.say(t);
      s.end();
      await s.done;
    }
    expect(h.frames[0]!.turn).not.toBe(h.frames[2]!.turn);
  });

  test("the hourly cap counts one per message, not per chunk", async () => {
    const h = rig();
    await tab(h);
    for (let i = 0; i < EXPLICIT_PER_HOUR; i++) {
      h.t += 2000; // the one before was heard, well within the hour
      await tab(h);
      const s = h.x.openReply("web", "m1");
      for (const c of ["Satu.", "Dua.", "Tiga."]) s.say(c);
      s.end();
      expect((await s.done).spoken).toBe(true);
    }
    const over = h.x.openReply("web", "m1");
    over.say("Satu lagi.");
    over.end();
    expect((await over.done).why).toContain("hourly");
    expect(h.speech).toHaveLength(EXPLICIT_PER_HOUR * 3);
  });

  test("cancel drops the chunks not yet spoken", async () => {
    const h = rig();
    await tab(h);
    const s = h.x.openReply("web", "m1");
    s.say("Kalimat satu.");
    s.say("Kalimat dua.");
    s.cancel();
    await s.done;
    expect(h.speech).toEqual([]);
  });

  test("a failed chunk stops the rest of the turn but still sends the end frame", async () => {
    const h = rig();
    await tab(h);
    h.ttsStatus = 400;
    const s = h.x.openReply("web", "m1");
    s.say("Kalimat satu.");
    s.say("Kalimat dua.");
    s.end();
    const r = await s.done;
    expect(r.spoken).toBe(false);
    expect(h.speech).toHaveLength(1); // the first clip is made alone (T-2345): it failed, so the second is not tried
    expect(h.frames.map((f) => f.end ?? false)).toEqual([true]);
  });

  test("a message is read up to 20,000 characters (1,500 until T-2345), secrets masked, and what is left is told", async () => {
    const h = rig();
    await tab(h);
    const unread: [number, string][] = [];
    const s = h.x.openReply("web", "m1", { onUnread: (n, why) => void unread.push([n, why]) });
    s.say(`Tokennya ${SECRET} sudah diganti.`);
    for (let i = 0; i < 110; i++) s.say(`${"kata ".repeat(40)}akhir.`); // no digits: the engine gets them written out, longer than what the cap counts
    s.end();
    // Speech is made a little ahead of what is heard: time passes until the reply is through.
    let over = false;
    void s.done.then(() => (over = true));
    while (!over) {
      h.t += 30_000;
      await tab(h);
      await Bun.sleep(5);
    }
    expect(h.speech[0]!.input).not.toContain(SECRET);
    const total = h.speech.reduce((n, x) => n + x.input.length, 0);
    expect(total).toBeLessThanOrEqual(20_000);
    expect(total).toBeGreaterThan(19_700);
    expect(h.speech.length).toBeLessThan(111);
    expect(unread).toEqual([[expect.any(Number), "it is longer than 20000 characters"]]);
    expect(unread[0]![0]).toBeGreaterThan(1000);
  });

  test("a Telegram reply is not streamed, and the computer route plays without an end frame", async () => {
    const h = rig();
    const tg = h.x.openReply("telegram", "m1");
    tg.say("Halo.");
    tg.end();
    expect((await tg.done).why).toBe(NO_TELEGRAM_WHY);
    const s = h.x.openReply("web", "m1");
    s.say("Halo dari komputer.");
    s.end();
    expect(await s.done).toEqual({ spoken: true, where: "computer" });
    expect(h.played).toBe(1);
    expect(h.frames).toEqual([]);
  });
});

describe("openReply makes clips ahead (T-827)", () => {
  const WORDS = ["Satu.", "Dua.", "Tiga.", "Empat.", "Lima.", "Enam."];
  /** A rig whose speech calls wait until the test settles them by input. */
  async function held() {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    const gates = new Map<string, (status: number) => void>();
    h.hold = (input) => new Promise<number>((res) => gates.set(input, res));
    const settle = async (input: string, status = 200) => {
      gates.get(input)!(status);
      await Bun.sleep(5);
    };
    return Object.assign(h, { settle });
  }
  const tick = () => Bun.sleep(5);

  // Until T-2345 three were made at once from the start, which shared one processor and delayed the first words.
  test("one call until the first clip is ready, then two at once; clips go out in order even when a later one is made first", async () => {
    const h = await held();
    const s = h.x.openReply("web", "m1");
    for (const w of WORDS.slice(0, 5)) s.say(w);
    s.end();
    await tick();
    expect(h.speech.map((x) => x.input)).toEqual(["Satu."]);
    await h.settle("Satu.");
    expect(h.speech.map((x) => x.input)).toEqual(["Satu.", "Dua.", "Tiga."]);
    await h.settle("Tiga.");
    expect(h.frames.map((f) => f.text)).toEqual(["Satu."]); // Tiga is made, but Dua is not yet
    await h.settle("Dua.");
    expect(h.speech).toHaveLength(5);
    await h.settle("Lima.");
    await h.settle("Empat.");
    expect(await s.done).toEqual({ spoken: true, where: "browser" });
    expect(h.maxInFlight).toBe(2);
    expect(h.frames.map((f) => [f.seq, f.text, f.end ?? false])).toEqual([[0, "Satu.", false], [1, "Dua.", false], [2, "Tiga.", false], [3, "Empat.", false], [4, "Lima.", false], [5, "", true]]);
  });

  test("cancel mid-flight drops the calls not started and the clips still being made", async () => {
    const h = await held();
    const s = h.x.openReply("web", "m1");
    for (const w of WORDS.slice(0, 5)) s.say(w);
    await tick();
    await h.settle("Satu.");
    s.cancel();
    for (const w of ["Tiga.", "Dua."]) await h.settle(w);
    expect((await s.done).spoken).toBe(true); // Satu was sent before
    expect(h.speech).toHaveLength(3);
    expect(h.frames.map((f) => [f.text, f.end ?? false])).toEqual([["Satu.", false], ["", true]]);
  });

  test("cancel while the first clip is made: it is not sent, and no other is started", async () => {
    const h = await held();
    const s = h.x.openReply("web", "m1");
    for (const w of WORDS.slice(0, 5)) s.say(w);
    await tick();
    s.cancel();
    await h.settle("Satu.");
    expect((await s.done).spoken).toBe(false);
    expect(h.speech).toHaveLength(1);
    expect(h.frames.map((f) => f.end ?? false)).toEqual([true]);
  });

  test("a 429 drops the turn to one call at a time; the failed chunk stops the rest of its message only, the end frame still goes", async () => {
    const h = await held();
    const s = h.x.openReply("web", "m1");
    for (const w of WORDS) s.say(w);
    s.next();
    const after = ["Tujuh.", "Delapan.", "Sembilan."];
    for (const w of after) s.say(w);
    s.end();
    await tick();
    await h.settle("Satu.");
    await h.settle("Dua.", 429);
    expect(h.speech).toHaveLength(3); // Tiga still runs: nothing new starts beside it
    await h.settle("Tiga.");
    for (const w of after) {
      expect(h.inFlight).toBe(1); // also after the first clip of the message, where two would run
      await h.settle(w);
    }
    expect(await s.done).toEqual({ spoken: true, where: "browser" });
    expect(h.speech.map((x) => x.input)).toEqual(["Satu.", "Dua.", "Tiga.", ...after]);
    expect(h.frames.map((f) => [f.text, f.end ?? false])).toEqual([["Satu.", false], ...after.map((w) => [w, false]), ["", true]]);
  });

  test("each browser turn's speed is kept and shown in the status", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    const s = h.x.openReply("web", "m1", { ownerAt: h.t - 4000 });
    s.say("Satu.");
    s.say("Dua.");
    s.end();
    await s.done;
    const [t, ...rest] = (await h.host.handlers["voice.status"]()).timing ?? [];
    expect(rest).toEqual([]);
    expect(t).toEqual({ turn: h.frames[0]!.turn!, managerId: "m1", ownerAt: h.t - 4000, firstDeltaAt: h.t, firstClipReadyAt: h.t, firstClipSentAt: h.t, chunks: 2, ttsMs: [0, 0] });
  });

  test("the status keeps the last 20 turns only; a turn on this Mac is not timed", async () => {
    const h = rig();
    const mac = h.x.openReply("web", "m1");
    mac.say("Halo.");
    mac.end();
    await mac.done;
    expect((await h.host.handlers["voice.status"]()).timing).toEqual([]);
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    for (let i = 0; i < 22; i++) {
      const s = h.x.openReply("web", `m${i}`);
      s.say("Halo.");
      s.end();
      await s.done;
      h.t += 1000; // heard out: another manager's reply waits for that (T-2345)
    }
    const list = (await h.host.handlers["voice.status"]()).timing ?? [];
    expect(list).toHaveLength(20);
    expect(list[0]!.managerId).toBe("m2");
  });
});

describe("samples", () => {
  test("this computer's voices, numbered, one after another, gender from the F/M prefix", async () => {
    const h = rig();
    const r = await h.x.samples("web");
    expect(r.where).toBe("computer");
    expect(r.samples.map((s) => [s.n, s.id, s.gender])).toEqual(FALLBACK_VOICES.map((id, i) => [i + 1, id, id.startsWith("F") ? "female" : "male"]));
    // On this computer each sample plays sentence by sentence: "Ini suara nomor N, ..." then the greeting.
    expect(h.played).toBe(20);
    expect(h.speech.map((s) => s.voice)).toEqual(FALLBACK_VOICES.flatMap((id) => [id, id]));
    expect(h.speech[0]!.input).toBe("Ini suara nomor satu, perempuan."); // the engine gets numbers as words (T-2560)
    expect(h.speech[10]!.input).toBe("Ini suara nomor enam, laki-laki.");
  });

  test("the match picks the gender only; one call per 30 seconds", async () => {
    const h = rig();
    const r = await h.x.samples("web", "contoh suara laki-laki yang berat");
    expect(r.samples.map((s) => [s.n, s.id])).toEqual([[1, "M1"], [2, "M2"], [3, "M3"], [4, "M4"], [5, "M5"]]);
    expect((await h.x.samples("web")).why).toContain("wait");
    h.t += SAMPLES_GAP_MS;
    expect((await h.x.samples("web", "female")).samples.map((s) => s.id)).toEqual(["F1", "F2", "F3", "F4", "F5"]);
  });

  test("web samples go to the ready tab as clips, in order", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    const r = await h.x.samples("web", "perempuan");
    expect(r.where).toBe("browser");
    expect(h.clips).toHaveLength(5);
    expect(h.clips[1]).toStartWith("Ini suara nomor 2");
  });

  test("genderOfMatch", () => {
    expect(genderOfMatch("suara cewek")).toBe("female");
    expect(genderOfMatch("female voices")).toBe("female");
    expect(genderOfMatch("male voices")).toBe("male");
    expect(genderOfMatch("suara pria")).toBe("male");
    expect(genderOfMatch("yang tenang")).toBeNull();
    expect(genderOfMatch(undefined)).toBeNull();
  });
});

describe("test and preview still answer through the engine", () => {
  test("preview gives a clip id; the stored clip is readable", async () => {
    const h = rig();
    const r = await h.host.handlers["voice.preview"]({ voice: "M1" });
    expect(r.ok).toBe(true);
    expect(h.host.clip(r.id!)).not.toBeNull();
    expect(h.speech[0]!.voice).toBe("M1");
  });

  test("greet takes the next sentence each time, in the owner's voice, with no gap and no cap", async () => {
    const h = rig({ voice: "M2", maxPerHour: 0 });
    const said: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await h.host.handlers["voice.greet"]();
      expect([r.ok, r.text]).toEqual([true, GREET_SPEECH.id[i % GREET_SPEECH.id.length]]);
      expect(await h.host.handlers["voice.clip"]({ id: r.id! })).not.toBeNull();
      said.push(r.id!);
    }
    expect(new Set(said).size).toBe(4);
    expect(h.speech.map((s) => s.input)).toEqual([...GREET_SPEECH.id, GREET_SPEECH.id[0]!]);
    expect(h.speech.every((s) => s.voice === "M2")).toBe(true);
    h.token = null;
    expect(await h.host.handlers["voice.greet"]()).toEqual({ ok: false, ms: 0, error: SAY.cantHere });
  });
});
