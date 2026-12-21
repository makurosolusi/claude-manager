import { describe, expect, test } from "bun:test";
import { VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { EXPLICIT_PER_HOUR, genderOfMatch, NO_KEY_WHY, NO_TELEGRAM_WHY, SAMPLES_GAP_MS } from "../src/voice/voice.explicit.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import type { BrowserClip } from "../src/voice/voice.types.ts";

const SECRET = "vault-value-123456";

function rig(settings: Partial<VoiceSettings> = {}) {
  const r = {
    t: 1_000_000_000,
    token: "tts-secret" as string | null,
    canPlay: true,
    locked: false as boolean | null,
    speech: [] as { input: string; voice: string }[],
    played: 0,
    clips: [] as string[],
    clipOwners: [] as (string | undefined)[],
    frames: [] as BrowserClip[],
    ttsStatus: 200,
    modelRuns: 0,
    voices: [{ id: "F1", gender: "female" }, "F2", "M1", { id: "X9", gender: "male", description: "deep" }] as unknown[],
  };
  const fetchFake = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/audio/voices")) return Response.json({ voices: r.voices });
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "supertonic-3" }] });
    const body = JSON.parse(String(init.body));
    r.speech.push({ input: body.input, voice: body.voice });
    return r.ttsStatus === 200 ? new Response(new Uint8Array([1, 2, 3])) : new Response("x", { status: r.ttsStatus });
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, baseUrl: "http://127.0.0.1:9/v1", enabled: false, ...settings }),
    token: async () => r.token,
    lang: () => "id",
    quiet: () => true, // speech on request ignores quiet hours
    telegram: { ownerActiveAt: () => null },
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
    timing: { retryMs: 0 },
    fetch: fetchFake,
    run: async () => (r.modelRuns++, { code: 1, stdout: "", stderr: "no model in tests" }),
    probe: async () => ({ hidIdleMs: 0, locked: r.locked, mediaAwake: false }),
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

  test("telegram: never spoken (no voice notes), even with a tab and this Mac ready; nothing is synthesized", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    expect(await h.x.speak("Sudah selesai.", "telegram")).toEqual({ spoken: false, where: null, why: NO_TELEGRAM_WHY });
    expect((await h.x.samples("telegram")).where).toBeNull();
    expect(h.speech).toHaveLength(0);
    expect(h.clips).toHaveLength(0);
    expect(h.played).toBe(0);
  });

  test("no speech key: not spoken, and the reason points to Settings, not a command", async () => {
    const h = rig();
    h.token = null;
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: false, where: null, why: NO_KEY_WHY });
    expect(NO_KEY_WHY).toContain("Settings");
  });

  test(`at most ${EXPLICIT_PER_HOUR} per hour across the host`, async () => {
    const h = rig();
    for (let i = 0; i < EXPLICIT_PER_HOUR; i++) expect((await h.x.speak(`Kabar ${i}.`, "web")).spoken).toBe(true);
    expect((await h.x.speak("Satu lagi.", "web")).why).toContain("hourly");
    h.t += 3_600_000;
    expect((await h.x.speak("Jam baru.", "web")).spoken).toBe(true);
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

  test("the hourly cap counts one per turn, not per chunk", async () => {
    const h = rig();
    await tab(h);
    for (let i = 0; i < EXPLICIT_PER_HOUR; i++) {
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
    h.ttsStatus = 401;
    const s = h.x.openReply("web", "m1");
    s.say("Kalimat satu.");
    s.say("Kalimat dua.");
    s.end();
    const r = await s.done;
    expect(r.spoken).toBe(false);
    expect(h.speech).toHaveLength(1);
    expect(h.frames.map((f) => f.end ?? false)).toEqual([true]);
  });

  test("a turn is read up to 1500 characters, secrets masked, code skipped", async () => {
    const h = rig();
    await tab(h);
    const s = h.x.openReply("web", "m1");
    s.say(`Tokennya ${SECRET} sudah diganti.`);
    for (let i = 0; i < 12; i++) s.say(`${"kata ".repeat(40)}akhir${i}.`);
    s.end();
    await s.done;
    expect(h.speech[0]!.input).not.toContain(SECRET);
    const total = h.speech.reduce((n, x) => n + x.input.length, 0);
    expect(total).toBeLessThanOrEqual(1500);
    expect(total).toBeGreaterThan(1300);
    expect(h.speech.length).toBeLessThan(13);
  });

  test("Telegram is never spoken, and the computer route plays without an end frame", async () => {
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

describe("samples", () => {
  test("numbered, one after another, gender from the server or the F/M prefix", async () => {
    const h = rig();
    const r = await h.x.samples("web");
    expect(r.where).toBe("computer");
    expect(r.samples.map((s) => [s.n, s.id, s.gender])).toEqual([[1, "F1", "female"], [2, "F2", "female"], [3, "M1", "male"], [4, "X9", "male"]]);
    expect(r.samples[3]!.description).toBe("deep");
    // On this computer each sample plays sentence by sentence: "Ini suara nomor N, ..." then the greeting.
    expect(h.played).toBe(8);
    expect(h.speech.map((s) => s.voice)).toEqual(["F1", "F1", "F2", "F2", "M1", "M1", "X9", "X9"]);
    expect(h.speech[0]!.input).toBe("Ini suara nomor 1, perempuan.");
    expect(h.speech[4]!.input).toBe("Ini suara nomor 3, laki-laki.");
  });

  test("the match picks the gender only; one call per 30 seconds", async () => {
    const h = rig();
    const r = await h.x.samples("web", "contoh suara laki-laki yang berat");
    expect(r.samples.map((s) => [s.n, s.id])).toEqual([[1, "M1"], [2, "X9"]]);
    expect((await h.x.samples("web")).why).toContain("wait");
    h.t += SAMPLES_GAP_MS;
    expect((await h.x.samples("web", "female")).samples.map((s) => s.id)).toEqual(["F1", "F2"]);
  });

  test("web samples go to the ready tab as clips, in order", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    const r = await h.x.samples("web", "perempuan");
    expect(r.where).toBe("browser");
    expect(h.clips).toHaveLength(2);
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
});
