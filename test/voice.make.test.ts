import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import { SAY } from "../src/speech/speech.listen.ts";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { startVoice, type VoiceDeps, type VoiceHost } from "../src/voice/voice.host.ts";
import { fakeFiles, WAV } from "./fixtures/speech/engine.fixture.ts";

// `makeAudio`: audio for a voice note. The engine and the machine's voice are fakes; nothing is played or spoken.

const OWN_AUDIO = new Uint8Array([0x52, 0x49, 0x46, 0x46]);
let host: VoiceHost | null = null;
beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => {
  host?.dispose();
  process.env.CM_LOCAL_SPEECH = "off";
});

function rig(over: Partial<VoiceDeps> = {}, settings: Partial<VoiceSettings> = {}, own: boolean = true) {
  const r = { urls: [] as string[], inputs: [] as string[], own: [] as string[], usage: [] as UsageRow[], played: 0, files: fakeFiles(), status: 200 };
  const builtIn: MacVoice = { speak: async (input) => (r.own.push(input), OWN_AUDIO), lacks: async () => false };
  host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, ...settings }),
    token: async () => "",
    lang: () => "id",
    quiet: () => true,
    telegram: { ownerActiveAt: () => null },
    toBrowser: () => void r.played++,
    play: async () => void r.played++,
    nameOf: () => "Alpha",
    isChat: () => true,
    notice: () => {},
    withdraw: () => {},
    log: () => {},
    claudeBin: "claude",
    model: "haiku",
    volume: () => 1,
    secrets: async () => ["vault-value-1234567890"],
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      r.urls.push(String(url));
      r.inputs.push((JSON.parse(String(init?.body)) as { input: string }).input);
      return r.status === 200 ? new Response(WAV) : new Response("no", { status: r.status });
    }) as unknown as typeof fetch,
    speech: { usage: (row) => void r.usage.push(row), builtIn: own ? builtIn : null, files: r.files },
    ...over,
  });
  return { r, host };
}

describe("makeAudio", () => {
  test("makes audio on this computer with voice off, masked, unplayed and outside the hourly cap", async () => {
    const { r, host } = rig({}, { enabled: false, maxPerHour: 1 });
    expect(await host.makeAudio("Halo vault-value-1234567890.", "id")).toEqual({ audio: WAV });
    expect(await host.makeAudio("Lagi.", "id")).toEqual({ audio: WAV });
    expect(r.urls).toEqual([`${LOCAL_BASE}/audio/speech`, `${LOCAL_BASE}/audio/speech`]);
    expect(r.inputs[0]).not.toContain("vault-value");
    expect(r.usage.map((u) => [u.id, u.role, u.ok, u.usd])).toEqual([["local", "speak", true, 0], ["local", "speak", true, 0]]);
    expect([r.played, r.own]).toEqual([0, []]);
    expect((await host.handlers["voice.status"]()).spokenThisHour).toBe(0);
  });

  test("while its files are missing they start to come, and the machine's own voice speaks at once", async () => {
    const { r, host } = rig();
    r.files.there = false;
    expect(await host.makeAudio("Halo.", "id")).toEqual({ audio: OWN_AUDIO });
    expect([r.urls, r.files.asked]).toEqual([[], ["speak id"]]);
  });

  test("a language he set is the one spoken; none or auto keeps the text's", async () => {
    process.env.CM_LOCAL_SPEECH = "off"; // the machine's voice alone, which is told the language
    for (const [set, want] of [["ja-JP", "ja"], ["English", "en"], [null, "id"], ["auto", "id"], ["en-US", "en"]] as const) {
      const langs: string[] = [];
      const builtIn: MacVoice = { speak: async (_input, lang) => (langs.push(lang), OWN_AUDIO), lacks: async () => false };
      const { host } = rig({ speech: { builtIn, files: fakeFiles() } }, { lang: set });
      await host.makeAudio("Halo.", "id");
      expect([set, langs]).toEqual([set, [want]]);
      host.dispose();
    }
  });

  test("never throws: nothing that can speak and a failing engine give a plain why", async () => {
    expect(await rig({ token: async () => null }, {}, false).host.makeAudio("Halo.", "id")).toEqual({ why: SAY.cantHere });
    host?.dispose();
    const down = rig({}, {}, false);
    down.r.status = 400;
    expect(await down.host.makeAudio("Halo.", "id")).toEqual({ why: expect.any(String) });
    expect(down.r.usage.map((u) => [u.id, u.ok])).toEqual([["local", false]]);
  });
});
