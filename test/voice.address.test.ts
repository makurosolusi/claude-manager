import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { ADDRESS_PROBLEM_TEXT, VOICE_DEFAULTS, VOICE_SETTINGS, voiceSettings } from "../src/voice/voice.config.ts";
import { startVoice, type VoiceDeps } from "../src/voice/voice.host.ts";

const cfg = (baseUrl?: unknown): Config => ({ voice: baseUrl === undefined ? {} : { baseUrl } }) as unknown as Config;
const row = VOICE_SETTINGS.find((s) => s.key === "voice.baseUrl")!;

describe("the speech server address", () => {
  test("Telegram voice notes are off by default and only a real boolean turns them on", () => {
    expect(VOICE_DEFAULTS.telegram).toBe(false);
    expect(voiceSettings(cfg()).telegram).toBe(false);
    expect(voiceSettings({ voice: { telegram: "yes" } } as unknown as Config).telegram).toBe(false);
    expect(voiceSettings({ voice: { telegram: true } } as unknown as Config).telegram).toBe(true);
  });
  test("only a missing address reads as the default server", () => {
    expect(voiceSettings(cfg()).baseUrl).toBe(VOICE_DEFAULTS.baseUrl);
    expect(voiceSettings(cfg("  ")).addressProblem).toBeNull();
    const ok = voiceSettings(cfg("http://127.0.0.1:8123/v1/"));
    expect(ok.baseUrl).toBe("http://127.0.0.1:8123/v1");
    expect(ok.addressProblem).toBeNull();
  });
  test.each(["http://example.com/v1", "https://user:pw@example.com/v1", "not a url", "https://example.com/v1"])("an unusable saved address (%s) never becomes the default", (bad) => {
    const s = voiceSettings(cfg(bad));
    expect(s.addressProblem).toBe(ADDRESS_PROBLEM_TEXT);
    expect(s.baseUrl).toBe("");
  });
  test("the saver refuses what the reader refuses, and accepts what it accepts", async () => {
    for (const bad of ["http://example.com/v1", "https://example.com/v1", "https://u:p@example.com", "nope"]) {
      await expect(row.check!(bad)).rejects.toThrow("The speech server address can't be used");
      expect(voiceSettings(cfg(bad)).addressProblem).not.toBeNull();
    }
    for (const good of ["http://127.0.0.1:9/v1", "http://localhost:9/v1/"]) {
      await row.check!(good);
      expect(voiceSettings(cfg(good)).addressProblem).toBeNull();
    }
  });
});

function host(settings: ReturnType<typeof voiceSettings>, over: Partial<VoiceDeps> = {}) {
  const requests: string[] = [];
  const h = startVoice({
    settings: () => settings,
    token: async () => "tts-secret",
    lang: () => "id",
    quiet: () => false,
    telegram: { sendable: () => true, sendVoice: async () => {}, ownerActiveAt: () => null },
    toBrowser: () => {},
    nameOf: (id) => id ?? "Mgr",
    isChat: () => true,
    notice: () => {},
    withdraw: () => {},
    log: () => {},
    now: () => 1_000_000_000,
    claudeBin: "claude",
    model: "haiku",
    volume: () => 0.5,
    timing: { batchMs: 3_600_000, urgentMs: 3_600_000, retryMs: 0 },
    fetch: (async (url: string) => void requests.push(url)) as unknown as typeof fetch,
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    probe: async () => ({ hidIdleMs: 3_600_000, locked: false, mediaAwake: false }),
    play: async () => {},
    canPlay: () => true,
    ...over,
  });
  return { h, requests };
}

describe("the engine with an unusable address", () => {
  test("contacts no server, and Last problem says the address can't be used", async () => {
    const { h, requests } = host(voiceSettings(cfg("http://example.com/v1")));
    h.offerItem({ kind: "questions", text: "Boleh deploy?", urgent: true, dedupe: "q:a:1" });
    await h.flush();
    const t = await h.handlers["voice.test"]({ where: "computer" });
    expect(t).toEqual({ ok: false, ms: 0, error: ADDRESS_PROBLEM_TEXT });
    const s = await h.handlers["voice.status"]();
    expect(s.lastError).toBe(ADDRESS_PROBLEM_TEXT);
    expect(requests).toEqual([]);
    h.dispose();
  });
  test("Test voice against a closed local port is a network failure, not a refused key", async () => {
    const closed = voiceSettings(cfg("http://127.0.0.1:1/v1"));
    const { h } = host(closed, { fetch: undefined, probe: async () => ({ hidIdleMs: 0, locked: false, mediaAwake: false }) });
    const t = await h.handlers["voice.test"]({ where: "computer" });
    expect(t.ok).toBe(false);
    expect(t.kind).toBe("network");
    expect(t.error).not.toContain("refused the token");
    h.dispose();
  });
});
