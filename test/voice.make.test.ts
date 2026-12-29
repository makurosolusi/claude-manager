import { afterEach, describe, expect, test } from "bun:test";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { NO_KEY } from "../src/speech/speech.catalog.ts";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { startVoice, type VoiceDeps, type VoiceHost } from "../src/voice/voice.host.ts";

// `makeAudio`: audio for a voice note. The speech server and the machine's voice are fakes; nothing is played or spoken.

const SERVER_AUDIO = new Uint8Array([0x49, 0x44, 0x33]);
const OWN_AUDIO = new Uint8Array([0x52, 0x49, 0x46, 0x46]);
let host: VoiceHost | null = null;
afterEach(() => {
  host?.dispose();
  process.env.CM_LOCAL_SPEECH = "off";
});

function rig(over: Partial<VoiceDeps> = {}, settings: Partial<VoiceSettings> = {}, own: boolean = true) {
  const r = { inputs: [] as string[], own: [] as string[], usage: [] as UsageRow[], played: 0 };
  const builtIn: MacVoice = { speak: async (input) => (r.own.push(input), OWN_AUDIO), lacks: async () => false };
  host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, baseUrl: "http://127.0.0.1:9/v1", model: "tts-1", voice: "nova", ...settings }),
    token: async () => "tts-secret",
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
      if (!String(url).endsWith("/audio/speech")) return new Response("no", { status: 404 });
      r.inputs.push((JSON.parse(String(init?.body)) as { input: string }).input);
      return new Response(SERVER_AUDIO);
    }) as unknown as typeof fetch,
    speech: { order: () => ["server"], key: async () => null, usage: (row) => void r.usage.push(row), builtIn: own ? builtIn : null },
    ...over,
  });
  return { r, host };
}

describe("makeAudio", () => {
  test("makes audio through the speaking chain with voice off, masked, unplayed and outside the hourly cap", async () => {
    const { r, host } = rig({}, { enabled: false, maxPerHour: 1 });
    expect(await host.makeAudio("Halo vault-value-1234567890.", "id")).toEqual({ audio: SERVER_AUDIO });
    expect(await host.makeAudio("Lagi.", "id")).toEqual({ audio: SERVER_AUDIO });
    expect(r.inputs[0]).not.toContain("vault-value");
    expect(r.usage.map((u) => [u.role, u.ok])).toEqual([["speak", true], ["speak", true]]);
    expect(r.played).toBe(0);
    expect((await host.handlers["voice.status"]()).spokenThisHour).toBe(0);
  });

  test("past the month's cap only the machine's own voice speaks; an unreadable ledger counts as reached", async () => {
    for (const monthCapReached of [async () => true, async () => { throw new Error("ledger"); }]) {
      const { r, host } = rig({ monthCapReached });
      expect(await host.makeAudio("Halo.", "id")).toEqual({ audio: OWN_AUDIO });
      expect(r.inputs).toEqual([]);
      host.dispose();
    }
    const { r, host } = rig({ monthCapReached: async () => true }, {}, false);
    expect(await host.makeAudio("Halo.", "id")).toEqual({ why: expect.stringContaining("cost limit") });
    expect(r.inputs).toEqual([]);
  });

  test("past the month's cap this computer goes on alone; while its files are missing it is as before and they start to come", async () => {
    process.env.CM_LOCAL_SPEECH = "on";
    let here = true;
    const started: string[] = [];
    const urls: string[] = [];
    const files: LocalFiles = { here: () => here, fetch: (role, lang) => void started.push(`${role} ${lang}`), state: () => ({ state: "missing", done: 0, total: 1 }) };
    const usage: UsageRow[] = [];
    const { r, host } = rig({
      monthCapReached: async () => true,
      fetch: (async (url: string) => (urls.push(url), new Response(OWN_AUDIO))) as unknown as typeof fetch,
      speech: { order: () => ["openai", "local", "server"], key: async (id) => (id === "local" ? NO_KEY : "k"), usage: (row) => void usage.push(row), builtIn: null, files },
    });
    expect(await host.makeAudio("Halo.", "id")).toEqual({ audio: OWN_AUDIO });
    expect(urls).toEqual([`${LOCAL_BASE}/audio/speech`]);
    expect(usage).toMatchObject([{ id: "local", ok: true, usd: 0 }]);
    here = false;
    expect(await host.makeAudio("Halo.", "id")).toEqual({ why: expect.stringContaining("cost limit") });
    expect([urls.length, started, r.own]).toEqual([1, ["speak id"], []]);
  });

  test("a language he set is the one spoken; none or auto keeps the text's", async () => {
    for (const [set, want] of [["ja-JP", "ja"], ["English", "en"], [null, "id"], ["auto", "id"], ["en-US", "en"]] as const) {
      const langs: string[] = [];
      const builtIn: MacVoice = { speak: async (_input, lang) => (langs.push(lang), OWN_AUDIO), lacks: async () => false };
      const { host } = rig({ monthCapReached: async () => true, speech: { order: () => ["server"], key: async () => null, builtIn } }, { lang: set });
      await host.makeAudio("Halo.", "id");
      expect([set, langs]).toEqual([set, [want]]);
      host.dispose();
    }
  });

  test("never throws: no key and a failing server give a plain why", async () => {
    expect(await rig({ token: async () => null }, {}, false).host.makeAudio("Halo.", "id")).toEqual({ why: expect.stringContaining("speech key") });
    host?.dispose();
    const down = (async () => new Response("no", { status: 400 })) as unknown as typeof fetch;
    expect(await rig({ fetch: down }, {}, false).host.makeAudio("Halo.", "id")).toEqual({ why: expect.any(String) });
  });
});
