import { describe, expect, test } from "bun:test";
import { browserRecognition, createLive, finalWords, langTag, LIVE_MAX_RESTARTS, type Recognition } from "../src/web/lib/live.transcript.ts";
import { appendTranscript, typedOf } from "../src/web/lib/mic.record.ts";
import { liveLabel } from "../src/web/components/conversation.button.tsx";
import { SPEECH_SETTINGS, livePreview } from "../src/speech/speech.config.ts";
import type { Config } from "../src/config/config.store.ts";

class Fake implements Recognition {
  static made: Fake[] = [];
  static failStart = false;
  lang = ""; continuous = false; interimResults = false;
  onresult: Recognition["onresult"] = null; onerror: Recognition["onerror"] = null; onend: Recognition["onend"] = null;
  started = 0; stopped = 0;
  constructor() { Fake.made.push(this); }
  start() { if (Fake.failStart) throw new Error("boom"); this.started++; }
  stop() { this.stopped++; }
  say(parts: [string, boolean][]) { this.onresult?.({ resultIndex: 0, results: parts.map(([t, f]) => ({ isFinal: f, 0: { transcript: t } })) }); }
}
const fresh = () => { Fake.made = []; Fake.failStart = false; };

describe("createLive", () => {
  test("interim then final then stop", () => {
    fresh();
    const seen: [string, boolean][] = [];
    const live = createLive({ ctor: Fake, lang: "id-ID" });
    live.start((t, f) => seen.push([t, f]));
    const r = Fake.made[0]!;
    expect([r.lang, r.continuous, r.interimResults, r.started]).toEqual(["id-ID", true, true, 1]);
    r.say([["halo", false]]);
    r.say([["halo dunia", true]]);
    r.say([["halo dunia", true], [" apa kabar", false]]);
    expect(seen).toEqual([["halo", false], ["halo dunia", true], ["halo dunia apa kabar", false]]);
    expect(live.stop()).toBe("halo dunia apa kabar");
    expect(r.stopped).toBe(1);
    expect(r.onresult).toBeNull();
  });

  test("a browser restart keeps the earlier words", () => {
    fresh();
    const seen: string[] = [];
    const live = createLive({ ctor: Fake });
    live.start((t) => seen.push(t));
    Fake.made[0]!.say([["satu", true]]);
    Fake.made[0]!.onend?.();
    expect(Fake.made).toHaveLength(2);
    Fake.made[1]!.say([["dua", false]]);
    expect(seen.at(-1)).toBe("satu dua");
  });

  test("no-speech restarts; a fatal error stops for good", () => {
    fresh();
    const live = createLive({ ctor: Fake });
    live.start(() => {});
    Fake.made[0]!.onerror?.({ error: "no-speech" });
    Fake.made[0]!.onend?.();
    expect(Fake.made).toHaveLength(2);
    Fake.made[1]!.onerror?.({ error: "not-allowed" });
    Fake.made[1]!.onend?.();
    expect(Fake.made).toHaveLength(2);
    expect(live.stop()).toBe("");
  });

  test("restarts are capped", () => {
    fresh();
    createLive({ ctor: Fake }).start(() => {});
    for (let i = 0; i < LIVE_MAX_RESTARTS + 5; i++) Fake.made.at(-1)!.onend?.();
    expect(Fake.made).toHaveLength(LIVE_MAX_RESTARTS + 1);
  });

  test("unsupported is a no-op", () => {
    const live = createLive({ ctor: null });
    live.start(() => { throw new Error("must not be called"); });
    expect(live.stop()).toBe("");
    expect(browserRecognition({})).toBeNull();
  });

  test("a recognition that throws on start never throws out", () => {
    fresh();
    Fake.failStart = true;
    const live = createLive({ ctor: Fake });
    expect(() => live.start(() => {})).not.toThrow();
    expect(live.stop()).toBe("");
  });

  test("finds the prefixed constructor", () => {
    expect(browserRecognition({ webkitSpeechRecognition: Fake })).toBe(Fake);
  });
});

describe("langTag", () => {
  test("maps the owner's language", () => {
    expect(langTag("id", "en-GB")).toBe("id-ID");
    expect(langTag("English", "id-ID")).toBe("en-US");
    expect(langTag("fr-FR", "en-US")).toBe("fr-FR");
    expect(langTag("Klingon", "en-US")).toBe("");
    expect(langTag(null, "de-DE")).toBe("de-DE");
    expect(langTag(undefined, undefined)).toBe("");
  });
});

describe("replace and fallback", () => {
  test("the server text replaces the live words", () => {
    expect(finalWords({ text: " halo dunia " }, "halo dnia")).toBe("halo dunia");
  });
  test("a failed or empty server answer keeps the live words", () => {
    expect(finalWords({ error: "x" }, "halo dunia")).toBe("halo dunia");
    expect(finalWords({ text: "  " }, " halo ")).toBe("halo");
    expect(finalWords({ error: "x" }, "")).toBeNull();
  });
  test("live words go after what was typed and typing keeps it", () => {
    expect(appendTranscript("tolong", "buka file")).toBe("tolong buka file");
    expect(typedOf("tolong buka file", "tolong", "buka file")).toEqual({ text: "tolong", keepLive: true });
    expect(typedOf("tolongX buka file", "tolong", "buka file")).toEqual({ text: "tolongX", keepLive: true });
    expect(typedOf("tolong buka", "tolong", "buka file")).toEqual({ text: "tolong buka", keepLive: false });
    expect(typedOf("abc", "ab", "")).toEqual({ text: "abc", keepLive: false });
  });
  test("the chip says Listening while live words flow, then Writing down, then Sending (T-877)", () => {
    expect(liveLabel("hearing", true)).toBe("Listening…");
    expect(liveLabel("transcribing", true)).toBe("Writing down…");
    expect(liveLabel("transcribing", false)).toBe("Writing down…");
    expect(liveLabel("sending", true)).toBe("Sending…");
    expect(liveLabel("hearing", false)).toBe("Hearing you…");
    expect(liveLabel("thinking", true)).toBe("Waiting for the reply…");
  });
});

describe("speech.livePreview", () => {
  const row = SPEECH_SETTINGS.find((s) => s.key === "speech.livePreview")!;
  test("is a manager-settable bool, on by default", () => {
    expect(row.type).toBe("bool");
    expect(row.default).toBe(true);
    expect(row.ownerOnly).toBeUndefined();
    expect(livePreview({} as Config)).toBe(true);
    expect(livePreview({ speech: { livePreview: false } } as Config)).toBe(false);
  });
});
