import { describe, expect, test } from "bun:test";
import { VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { EXPLICIT_PER_HOUR, genderOfMatch, NO_KEY_WHY, SAMPLES_GAP_MS } from "../src/voice/voice.explicit.ts";
import { startVoice } from "../src/voice/voice.host.ts";

const SECRET = "vault-value-123456";

function rig(settings: Partial<VoiceSettings> = {}) {
  const r = {
    t: 1_000_000_000,
    token: "tts-secret" as string | null,
    sendable: true,
    canPlay: true,
    locked: false as boolean | null,
    speech: [] as { input: string; voice: string }[],
    played: 0,
    notes: [] as string[],
    clips: [] as string[],
    clipOwners: [] as (string | undefined)[],
    voices: [{ id: "F1", gender: "female" }, "F2", "M1", { id: "X9", gender: "male", description: "deep" }] as unknown[],
  };
  const fetchFake = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/audio/voices")) return Response.json({ voices: r.voices });
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "supertonic-3" }] });
    const body = JSON.parse(String(init.body));
    r.speech.push({ input: body.input, voice: body.voice });
    return new Response(new Uint8Array([1, 2, 3]));
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, baseUrl: "http://127.0.0.1:9/v1", enabled: false, ...settings }),
    token: async () => r.token,
    lang: () => "id",
    quiet: () => true, // speech on request ignores quiet hours
    telegram: { sendable: () => r.sendable, sendVoice: async (_b, caption) => void r.notes.push(caption), ownerActiveAt: () => null },
    toBrowser: (c) => void (r.clips.push(c.text), r.clipOwners.push(c.managerId)),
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
    run: async () => ({ code: 1, stdout: "", stderr: "no model in tests" }),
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

  test("telegram: a voice note when Telegram can send, else a reason", async () => {
    const h = rig();
    expect(await h.x.speak("Sudah selesai.", "telegram")).toEqual({ spoken: true, where: "telegram" });
    expect(h.notes).toEqual(["Sudah selesai."]);
    h.sendable = false;
    expect((await h.x.speak("Lagi.", "telegram")).why).toContain("Telegram");
  });

  test("no speech key: not spoken, and the reason points to Settings, not a command", async () => {
    const h = rig();
    h.token = null;
    expect(await h.x.speak("Halo.", "web")).toEqual({ spoken: false, where: null, why: NO_KEY_WHY });
    expect(NO_KEY_WHY).toContain("Settings");
  });

  test(`at most ${EXPLICIT_PER_HOUR} per hour across the host`, async () => {
    const h = rig();
    for (let i = 0; i < EXPLICIT_PER_HOUR; i++) expect((await h.x.speak(`Kabar ${i}.`, "telegram")).spoken).toBe(true);
    expect((await h.x.speak("Satu lagi.", "telegram")).why).toContain("hourly");
    h.t += 3_600_000;
    expect((await h.x.speak("Jam baru.", "telegram")).spoken).toBe(true);
  });

  test("summarize: a short plain reply is spoken as it is, without a model run", async () => {
    const h = rig();
    await h.x.speak("Deploy sudah selesai dan semua tes lulus.", "telegram", { summarize: true });
    expect(h.speech[0]!.input).toBe("Deploy sudah selesai dan semua tes lulus.");
  });
});

describe("samples", () => {
  test("numbered, one after another, gender from the server or the F/M prefix; Telegram captions name the voice", async () => {
    const h = rig();
    const r = await h.x.samples("telegram");
    expect(r.where).toBe("telegram");
    expect(r.samples.map((s) => [s.n, s.id, s.gender])).toEqual([[1, "F1", "female"], [2, "F2", "female"], [3, "M1", "male"], [4, "X9", "male"]]);
    expect(r.samples[3]!.description).toBe("deep");
    expect(h.notes).toEqual(["1 - F1, female", "2 - F2, female", "3 - M1, male", "4 - X9, male"]);
    expect(h.speech.map((s) => s.voice)).toEqual(["F1", "F2", "M1", "X9"]);
    expect(h.speech[0]!.input).toStartWith("Ini suara nomor 1, perempuan.");
    expect(h.speech[2]!.input).toStartWith("Ini suara nomor 3, laki-laki.");
  });

  test("the match picks the gender only; one call per 30 seconds", async () => {
    const h = rig();
    const r = await h.x.samples("telegram", "contoh suara laki-laki yang berat");
    expect(r.samples.map((s) => [s.n, s.id])).toEqual([[1, "M1"], [2, "X9"]]);
    expect((await h.x.samples("telegram")).why).toContain("wait");
    h.t += SAMPLES_GAP_MS;
    expect((await h.x.samples("telegram", "female")).samples.map((s) => s.id)).toEqual(["F1", "F2"]);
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
