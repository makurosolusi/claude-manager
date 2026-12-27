import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { ADDRESS_PROBLEM_TEXT, NO_ADDRESS_TEXT, VOICE_DEFAULTS, VOICE_SETTINGS, voiceSettings } from "../src/voice/voice.config.ts";
import { startVoice, type VoiceDeps } from "../src/voice/voice.host.ts";

const cfg = (baseUrl?: unknown): Config => ({ voice: baseUrl === undefined ? {} : { baseUrl } }) as unknown as Config;
const row = VOICE_SETTINGS.find((s) => s.key === "voice.baseUrl")!;

describe("the speech server address", () => {
  test("an old saved voice.telegram or where=telegram still loads: the key is dropped and where reads as auto", () => {
    const old = voiceSettings({ voice: { telegram: true, where: "telegram", awayMin: 9 } } as unknown as Config);
    expect(old).not.toHaveProperty("telegram");
    expect(old.where).toBe("auto");
    expect(old.awayMin).toBe(9);
    expect(VOICE_SETTINGS.some((s) => s.key === "voice.telegram")).toBe(false);
  });
  test("no server is built in: a missing or cleared address reads as none, without a problem", () => {
    expect(VOICE_DEFAULTS.baseUrl).toBe("");
    for (const none of [undefined, "", "  "]) expect(voiceSettings(cfg(none))).toMatchObject({ baseUrl: "", addressProblem: null });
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
    await row.check!(""); // clearing the address
  });
});

function host(settings: ReturnType<typeof voiceSettings>, over: Partial<VoiceDeps> = {}) {
  const requests: string[] = [];
  const h = startVoice({
    settings: () => settings,
    token: async () => "tts-secret",
    lang: () => "id",
    quiet: () => false,
    telegram: { ownerActiveAt: () => null },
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

describe("the engine with no address", () => {
  const away = voiceSettings(cfg());

  test("sends nothing and records no problem, even with a saved key", async () => {
    const notices: string[] = [];
    const { h, requests } = host(away, { notice: (t) => void notices.push(t) });
    h.offerItem({ kind: "questions", text: "Boleh deploy?", urgent: true, dedupe: "q:a:1" });
    await h.flush();
    expect(await h.handlers["voice.status"]()).toMatchObject({ token: true, lastError: null });
    expect(requests).toEqual([]);
    expect(notices).toEqual([]);
    h.dispose();
  });

  test("the next provider speaks, without a notice about Custom", async () => {
    const notices: string[] = [];
    const urls: string[] = [];
    const { h } = host(away, {
      notice: (t) => void notices.push(t),
      fetch: (async (url: string) => (urls.push(url), new Response(new Uint8Array([1, 2, 3])))) as unknown as typeof fetch,
      speech: { order: () => ["server", "openai"], key: async () => "k".repeat(24), base: { openai: "http://127.0.0.1:9/v1" }, pick: async () => ({ model: "tts-1", voice: "nova" }) },
    });
    expect(await h.handlers["voice.test"]({ where: "computer" })).toMatchObject({ ok: true });
    expect([...new Set(urls)]).toEqual(["http://127.0.0.1:9/v1/audio/speech"]);
    expect(notices).toEqual([]);
    h.dispose();
  });

  test("test, preview, voices and samples say no address is set, and request nothing", async () => {
    const { h, requests } = host(away);
    const error = NO_ADDRESS_TEXT;
    expect(await h.handlers["voice.test"]({ where: "computer" })).toEqual({ ok: false, ms: 0, error });
    expect(await h.handlers["voice.preview"]({ voice: "F1" })).toEqual({ ok: false, ms: 0, error });
    expect(await h.explicit!.voices()).toEqual([]);
    expect((await h.handlers["voice.status"]()).lastError).toBeNull();
    expect(requests).toEqual([]);
    h.dispose();
  });
});

describe("the engine with a saved address", () => {
  // loopback stands in for the owner's https server: under test a remote address is refused
  test("sends the server's token there and nowhere else", async () => {
    const seen: [string, string | null][] = [];
    const { h } = host(voiceSettings(cfg("http://127.0.0.1:9/v1")), {
      fetch: (async (url: string, init?: RequestInit) => (seen.push([url, new Headers(init?.headers).get("authorization")]), new Response(new Uint8Array([1])))) as unknown as typeof fetch,
    });
    expect(await h.handlers["voice.test"]({ where: "computer" })).toMatchObject({ ok: true });
    expect(seen.map(([u]) => u)).toContain("http://127.0.0.1:9/v1/audio/speech");
    expect(seen.every(([u, auth]) => u.startsWith("http://127.0.0.1:9/v1/") && auth === "Bearer tts-secret")).toBe(true);
    h.dispose();
  });
});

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
