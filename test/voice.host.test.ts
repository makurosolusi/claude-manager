import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import type { Card } from "../src/board/board.types.ts";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { NO_KEY } from "../src/speech/speech.catalog.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { DEFAULT_MODEL, VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { startVoice, type VoiceDeps } from "../src/voice/voice.host.ts";

afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));
const MIN = 60_000;
const IDLE = { hidIdleMs: 30 * MIN, locked: false, mediaAwake: false };

function rig(over: Partial<VoiceDeps> = {}, settings: Partial<VoiceSettings> = {}) {
  const clock = { t: 1_000_000_000 };
  const r = {
    clock,
    notices: [] as string[],
    withdrawn: 0,
    summaries: [] as string[],
    requests: [] as { input: string; auth: string | null }[],
    played: [] as { file: string; mode: number; exists: boolean }[],
    browserClips: [] as { id: string; text: string; at: number; managerId?: string }[],
    status: 200,
    facts: { ...IDLE } as typeof IDLE,
    token: "tts-secret" as string | null,
    quiet: false,
    ownerAt: null as number | null,
  };
  const run: OneshotRun = async (_a, o) => {
    r.summaries.push(o.stdin);
    return { code: 0, stdout: JSON.stringify({ structured_output: { speech: "Satu kabar. Dua kabar." }, total_cost_usd: 0.001 }), stderr: "" };
  };
  const fetchFake = (async (_url: string, init: RequestInit) => {
    r.requests.push({ input: JSON.parse(String(init.body)).input, auth: new Headers(init.headers).get("authorization") });
    return r.status === 200 ? new Response(new Uint8Array([1, 2, 3])) : new Response("x", { status: r.status });
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, baseUrl: "http://127.0.0.1:9/v1", ...settings }),
    token: async () => r.token,
    lang: () => "id",
    quiet: () => r.quiet,
    telegram: { ownerActiveAt: () => r.ownerAt },
    toBrowser: (c) => void r.browserClips.push(c),
    nameOf: (id) => id ?? "Mgr",
    isChat: (id) => id !== "unattended",
    notice: (t) => void r.notices.push(t),
    withdraw: () => void r.withdrawn++,
    log: () => {},
    now: () => r.clock.t,
    claudeBin: "claude",
    model: "haiku",
    volume: () => 0.5,
    timing: { batchMs: 3_600_000, urgentMs: 3_600_000, retryMs: 0 },
    fetch: fetchFake,
    run,
    probe: async () => r.facts,
    play: async (file) => void r.played.push({ file, mode: statSync(file).mode & 0o777, exists: existsSync(file) }),
    canPlay: () => true,
    ...over,
  });
  return Object.assign(r, { host }); // the same object, so a test can change status, facts, token and clock
}
const ask = (dedupe: string, text = "Boleh deploy?"): OutItem => ({ kind: "questions", text, urgent: true, dedupe });
const done = (dedupe: string): OutItem => ({ kind: "done", text: "Selesai", urgent: false, dedupe });

describe("playing on this Mac", () => {
  test("an idle unlocked Mac: one summary, one request per sentence, played in order from private temp files that are removed", async () => {
    const h = rig();
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(1);
    expect(h.requests.map((q) => q.input)).toEqual(["Satu kabar.", "Dua kabar."]);
    expect(h.requests.every((q) => q.auth === "Bearer tts-secret")).toBe(true);
    expect(h.played.map((p) => [p.mode, p.exists])).toEqual([[0o600, true], [0o600, true]]);
    expect(h.played.some((p) => existsSync(p.file))).toBe(false);
    h.host.dispose();
  });
  test("items inside one window are one batch, and a sixth waits for the next", async () => {
    const h = rig();
    for (let i = 0; i < 6; i++) h.host.offerItem(ask(`k${i}`, `Tanya ${i}`));
    await h.host.flush();
    expect(h.summaries).toHaveLength(1);
    expect(h.summaries[0]!.split("\n")).toHaveLength(5);
    await h.host.flush();
    expect(h.summaries).toHaveLength(2);
    h.host.dispose();
  });
  test("the same notice twice is spoken once; the same text under another key is not a duplicate", async () => {
    const h = rig();
    h.host.offerItem(ask("a"));
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.summaries[0]!.split("\n")).toHaveLength(1);
    h.clock.t += 7 * 3_600_000;
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(2);
    h.host.dispose();
  });
  test("one 'done' per manager per 10 minutes", async () => {
    const h = rig();
    h.host.offerItem(done("d1"));
    h.host.offerItem(done("d2"));
    await h.host.flush();
    expect(h.summaries[0]!.split("\n")).toHaveLength(1);
    h.clock.t += 11 * MIN;
    h.host.offerItem(done("d3"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(2);
    h.host.dispose();
  });
  test("kinds that are not asks, failures or done are not spoken", async () => {
    const h = rig();
    h.host.offerItem({ kind: "summary", text: "x", urgent: false });
    h.host.offerItem({ kind: "connection", text: "x", urgent: false });
    await h.host.flush();
    expect(h.summaries).toHaveLength(0);
  });
});

test("this computer's files still on their way: no notice and no pause, however often; the next update is spoken when they are here", async () => {
  process.env.CM_LOCAL_SPEECH = "on";
  let here = false;
  const files: LocalFiles = { here: () => here, fetch: () => undefined, state: () => ({ state: "fetching", done: 1_000_000, total: 145_000_000 }) };
  const h = rig({ token: async () => null, speech: { order: () => ["local"], key: async () => NO_KEY, builtIn: null, files } }, { baseUrl: "" });
  h.status = 503;
  for (let i = 0; i < 5; i++) {
    h.host.offerItem(ask(`k${i}`));
    await h.host.flush();
  }
  expect(h.requests.length).toBeGreaterThanOrEqual(5); // never paused
  expect(h.notices).toEqual([]);
  expect(await h.host.handlers["voice.status"]()).toMatchObject({ lastError: "This computer is fetching its speaking files: 1 of 145 MB done. Try again in a moment.", lastErrorKind: null });
  h.status = 200;
  here = true;
  h.host.offerItem(ask("last"));
  await h.host.flush();
  expect(h.played.length).toBeGreaterThan(0);
  h.host.dispose();
});

describe("when nothing is spoken", () => {
  const silent = async (h: ReturnType<typeof rig>) => {
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(0); // decided before the summary, so it costs nothing
    expect(h.requests).toHaveLength(0);
    h.host.dispose();
  };
  test("quiet hours", async () => silent(rig({ quiet: () => true })));
  test("the owner is at the Mac", async () => silent(rig({ probe: async () => ({ ...IDLE, hidIdleMs: 1000 }) })));
  test("the owner wrote on Telegram a minute ago", async () => {
    const h = rig();
    h.ownerAt = h.clock.t - MIN;
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(0);
  });
  test("voice is off", async () => silent(rig({}, { enabled: false })));
  test("no token", async () => {
    const h = rig();
    h.token = null;
    await silent(h);
  });
  test("an item that waited longer than 15 minutes is dropped", async () => {
    const h = rig();
    h.host.offerItem(ask("a"));
    h.clock.t += 16 * MIN;
    await h.host.flush();
    expect(h.summaries).toHaveLength(0);
  });
  test("the hourly cap", async () => {
    const h = rig({}, { maxPerHour: 2 });
    for (const k of ["a", "b", "c"]) {
      h.host.offerItem(ask(k));
      await h.host.flush();
    }
    expect(h.summaries).toHaveLength(2);
    h.clock.t += 61 * MIN;
    h.host.offerItem(ask("d"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(3);
  });
});

describe("Telegram", () => {
  test("a locked Mac with no tab stays text: no voice note, no summary, nothing synthesized", async () => {
    const h = rig();
    h.facts = { ...IDLE, locked: true };
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(0);
    expect(h.requests).toHaveLength(0);
    expect(h.played).toHaveLength(0);
    expect(h.browserClips).toHaveLength(0);
  });
});

describe("browser", () => {
  const tabReports = (h: ReturnType<typeof rig>) => h.host.handlers["voice.seen"]({ visible: true, audio: true, input: false });
  test("a ready tab gets one clip for the whole text; nothing plays here or on Telegram; the mp3 is served by id", async () => {
    const h = rig();
    await tabReports(h);
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.requests.map((q) => q.input)).toEqual(["Satu kabar. Dua kabar."]);
    expect(h.played).toHaveLength(0);
    expect(h.browserClips).toHaveLength(1);
    const c = h.browserClips[0]!;
    expect(c.text).toBe("Satu kabar. Dua kabar.");
    expect([...h.host.clip(c.id)!]).toEqual([1, 2, 3]);
    expect(await h.host.handlers["voice.clip"]({ id: c.id })).toBe("AQID");
    expect(await h.host.handlers["voice.clip"]({ id: "nope" })).toBeNull();
  });
  test("a heartbeat without input does not make the owner active; one with input does", async () => {
    const h = rig();
    await tabReports(h);
    expect((await h.host.handlers["voice.status"]()).route).toBe("browser");
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    expect((await h.host.handlers["voice.status"]()).route).toBe("text");
  });
  test("a hidden tab or one without sound is not ready, and a tab goes stale after two minutes", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({ visible: false, audio: true, input: false });
    await h.host.handlers["voice.seen"]({ visible: true, audio: false, input: false });
    expect((await h.host.handlers["voice.status"]()).browser).toBe(false);
    await tabReports(h);
    expect((await h.host.handlers["voice.status"]()).browser).toBe(true);
    h.clock.t += 3 * MIN;
    expect((await h.host.handlers["voice.status"]()).browser).toBe(false);
  });
  test("where=browser with no ready tab stays text", async () => {
    const h = rig({}, { where: "browser" });
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.summaries).toHaveLength(0);
  });
  test("voice.test where=browser needs a ready tab", async () => {
    const h = rig();
    expect((await h.host.handlers["voice.test"]({ where: "browser" })).ok).toBe(false);
    await tabReports(h);
    h.clock.t += 11_000;
    await tabReports(h);
    expect((await h.host.handlers["voice.test"]({ where: "browser" })).ok).toBe(true);
    expect(h.browserClips).toHaveLength(1);
  });
});

describe("clip store", () => {
  test("clips expire after 10 minutes and the store keeps at most CLIP_MAX (a streamed reply or a full set of samples)", async () => {
    let t = 0;
    const { createClips, CLIP_MAX } = await import("../src/voice/voice.clips.ts");
    expect(CLIP_MAX).toBe(32);
    const s = createClips(() => t);
    const last = CLIP_MAX;
    const ids = Array.from({ length: CLIP_MAX + 1 }, (_, i) => s.put(new Uint8Array([i])));
    expect(s.get(ids[0]!)).toBeNull();
    expect([...s.get(ids[1]!)!]).toEqual([1]);
    expect([...s.get(ids[last]!)!]).toEqual([last]);
    expect(new Set(ids).size).toBe(CLIP_MAX + 1);
    t += 10 * 60_000 - 1;
    expect(s.get(ids[last]!)).not.toBeNull();
    t += 1;
    expect(s.get(ids[last]!)).toBeNull();
  });
});

describe("failures", () => {
  test("a refused token pauses 30 minutes, shows one notice, and the next success withdraws it", async () => {
    const h = rig();
    h.status = 401;
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.notices).toEqual(["Manager voice: the speech server refused the key; update it in Settings › Voice › Manager voice"]);
    const before = h.requests.length;
    h.host.offerItem(ask("b"));
    await h.host.flush();
    expect(h.requests).toHaveLength(before); // paused
    h.clock.t += 31 * MIN;
    h.status = 200;
    h.host.offerItem(ask("c"));
    await h.host.flush();
    expect(h.withdrawn).toBe(1);
    expect(h.notices).toHaveLength(1);
  });
  test("the pause ends at once when the address or the key is changed", async () => {
    for (const change of ["address", "key"]) {
      const settings: Partial<VoiceSettings> = {};
      const h = rig({ settings: () => ({ ...VOICE_DEFAULTS, baseUrl: "http://127.0.0.1:9/v1", ...settings }) });
      h.status = 401;
      h.host.offerItem(ask("a"));
      await h.host.flush();
      h.status = 200;
      const before = h.requests.length;
      h.host.offerItem(ask("b"));
      await h.host.flush();
      expect(h.requests).toHaveLength(before); // nothing changed: still paused
      if (change === "address") settings.baseUrl = "http://127.0.0.1:9/v2";
      else h.token = "tts-secret-2";
      h.host.offerItem(ask("c"));
      await h.host.flush();
      expect({ change, spoke: h.requests.length > before, withdrawn: h.withdrawn }).toEqual({ change, spoke: true, withdrawn: 1 });
    }
  });
  test("a down server is retried once, then after three failed updates it pauses with one notice", async () => {
    const h = rig();
    h.status = 500;
    for (const k of ["a", "b", "c", "d"]) {
      h.host.offerItem(ask(k));
      await h.host.flush();
    }
    expect(h.requests).toHaveLength(6); // two tries for each of three updates; the fourth is paused
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("not answering");
    expect(JSON.stringify(h.notices)).not.toContain("tts-secret");
  });
  test("a speech server 5xx falls back to OpenRouter without a same-server retry, with one plain notice", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    let primary = 500;
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization") });
      if (url.endsWith("/audio/speech/models")) return Response.json({ data: [{ id: "microsoft/mai-voice-2.1-flash", voices: [{ id: "Gadis", language: "id-ID" }] }] });
      return url.startsWith("http://127.0.0.1:9/") && primary !== 200 ? new Response("x", { status: primary }) : new Response(new Uint8Array([1, 2, 3]));
    }) as unknown as typeof fetch;
    const rows: { id: string; ok: boolean; chars?: number }[] = [];
    const h = rig({ fetch: f, speech: { order: () => ["server", "openrouter"], key: async (id) => (id === "openrouter" ? "or-key" : null), base: { openrouter: "http://127.0.0.1:8/or" }, usage: (r) => void rows.push(r) } });
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.played).toHaveLength(2);
    expect(calls.filter((c) => c.url === "http://127.0.0.1:9/v1/audio/speech")).toHaveLength(2); // one per sentence, no retry
    expect(calls.filter((c) => c.url === "http://127.0.0.1:8/or/audio/speech").map((c) => c.auth)).toEqual(["Bearer or-key", "Bearer or-key"]);
    expect(h.notices).toEqual(["Manager voice: Custom is not answering; OpenRouter speaks meanwhile."]);
    expect(rows.filter((r) => r.ok).map((r) => [r.id, r.chars])).toEqual([["openrouter", 11], ["openrouter", 10]]);
    primary = 200;
    h.clock.t += 10 * MIN; // past the server's 5-minute cooldown
    h.host.offerItem(ask("b"));
    await h.host.flush();
    expect(h.withdrawn).toBe(1);
    h.host.dispose();
  });
  test("no server token but an OpenRouter key: updates are still spoken", async () => {
    const f = (async (url: string) => (url.endsWith("/models") ? Response.json({ data: [{ id: "m", voices: ["id-ID-A"] }] }) : new Response(new Uint8Array([1])))) as unknown as typeof fetch;
    const h = rig({ fetch: f, speech: { order: () => ["server", "openrouter"], key: async () => "or-key", base: { openrouter: "http://127.0.0.1:8/or" } } });
    h.token = null;
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.played).toHaveLength(2);
    h.host.dispose();
  });
});

describe("cards", () => {
  const card = (over: Partial<Card>): Card => ({ at: "t", state: "done", done: ["Fitur login selesai"], debt: [], next: [], open: 0, ...over });
  test("a done card of a chat manager is spoken, and the same card again is not", async () => {
    const h = rig();
    h.host.onCard("m1", card({}));
    h.host.onCard("m1", card({}));
    await h.host.flush();
    expect(h.summaries).toHaveLength(1);
    expect(h.summaries[0]).toContain("[done] m1: Fitur login selesai");
  });
  test("unattended managers, open cards and empty cards are silent; done-debt is an ask", async () => {
    const h = rig();
    h.host.onCard("unattended", card({}));
    h.host.onCard("m1", card({ state: "open", open: 2 }));
    h.host.onCard("m1", card({ done: [] }));
    await h.host.flush();
    expect(h.summaries).toHaveLength(0);
    h.host.onCard("m2", card({ state: "done-debt", debt: [{ kind: "question", text: "Pilih A atau B?" } as Card["debt"][number]] }));
    await h.host.flush();
    expect(h.summaries[0]).toContain("[ask] m2: Pilih A atau B?");
  });
});

describe("verbs", () => {
  test("voice.test speaks a fixed sentence without the presence rules, at most once per 10 seconds", async () => {
    const h = rig({}, {});
    h.facts = { ...IDLE, hidIdleMs: 0 }; // the owner is at the Mac: an update would stay text, a test still plays
    const a = await h.host.handlers["voice.test"]({ where: "computer" });
    expect(a.ok).toBe(true);
    expect(h.summaries).toHaveLength(0);
    expect(h.requests.length).toBeGreaterThan(0);
    expect((await h.host.handlers["voice.test"]({})).ok).toBe(false);
    h.clock.t += 11_000;
    const playedBefore = h.played.length;
    expect((await h.host.handlers["voice.test"]({})).ok).toBe(true); // auto with no tab: this computer, never Telegram
    expect(h.played.length).toBeGreaterThan(playedBefore);
  });
  test("a failed voice.test returns the error and its kind, and Last problem shows it", async () => {
    const h = rig();
    h.status = 401;
    const a = await h.host.handlers["voice.test"]({ where: "computer" });
    expect(a).toMatchObject({ ok: false, kind: "auth" });
    expect(a.error).toContain("speech server");
    const s = await h.host.handlers["voice.status"]();
    expect(s.lastError).toBe(a.error!);
    expect(s.lastErrorKind).toBe("auth");
  });
  test("a refused voice.test (no key) records the reason as the last problem", async () => {
    const h = rig();
    h.token = null;
    const a = await h.host.handlers["voice.test"]({ where: "computer" });
    expect(a).toEqual({ ok: false, ms: 0, error: "No speech key is stored yet" });
    expect((await h.host.handlers["voice.status"]()).lastError).toBe("No speech key is stored yet");
  });
  test("voice.status reports the token as a flag, never the value, and voice.seen keeps updates as text", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({});
    const s = await h.host.handlers["voice.status"]();
    expect(s.token).toBe(true);
    expect(s.route).toBe("text");
    expect(JSON.stringify(s)).not.toContain("tts-secret");
    expect(s.voices.length).toBeGreaterThan(0);
  });
  test("voice.test counts toward the hourly cap and is refused in quiet hours unless a place is named", async () => {
    const h = rig({}, { maxPerHour: 2 });
    expect((await h.host.handlers["voice.test"]({ where: "computer" })).ok).toBe(true);
    h.clock.t += 11_000;
    expect((await h.host.handlers["voice.test"]({ where: "computer" })).ok).toBe(true);
    h.clock.t += 11_000;
    expect((await h.host.handlers["voice.test"]({ where: "computer" })).ok).toBe(false); // cap of 2 reached
    const q = rig({ quiet: () => true });
    expect((await q.host.handlers["voice.test"]({})).ok).toBe(false);
    q.clock.t += 11_000;
    expect((await q.host.handlers["voice.test"]({ where: "computer" })).ok).toBe(true);
  });
});

describe("picking the model and previewing voices (T-696)", () => {
  /** A speech server that lists models and voices; every speech request's model and voice are kept. */
  function serverRig(settings: Partial<VoiceSettings> = {}) {
    const spoke: { model: string; voice: string }[] = [];
    const asked: string[] = [];
    const fetchServer = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      asked.push(`${init.method} ${path}`);
      if (path.endsWith("/models")) return Response.json({ data: [{ id: "whisper-1" }, { id: "tts-x" }] });
      if (path.endsWith("/audio/voices")) return Response.json(["F1", "M2"]);
      const body = JSON.parse(String(init.body));
      spoke.push({ model: body.model, voice: body.voice });
      return new Response(new Uint8Array([1, 2, 3]));
    }) as unknown as typeof fetch;
    return Object.assign(rig({ fetch: fetchServer }, settings), { spoke, asked });
  }

  test("auto speaks with the speech model the server lists; status shows the list and the pick", async () => {
    const h = serverRig();
    const s = await h.host.handlers["voice.status"]();
    expect(s).toMatchObject({ running: true, voices: ["F1", "M2"], models: ["whisper-1", "tts-x"], model: "tts-x" });
    expect((await h.host.handlers["voice.test"]({ where: "computer" })).ok).toBe(true);
    expect(h.spoke.every((x) => x.model === "tts-x")).toBe(true);
    for (const list of ["/v1/models", "/v1/audio/speech/models"]) expect(h.asked.filter((a) => a.endsWith(` ${list}`))).toHaveLength(1); // cached
  });

  test("a model the owner named is used as is; a server without a model list falls back to the default", async () => {
    const named = serverRig({ model: "my-model" });
    expect((await named.host.handlers["voice.status"]()).model).toBe("my-model");
    const plain = rig(); // its fake server answers no model list
    expect((await plain.host.handlers["voice.status"]()).model).toBe(DEFAULT_MODEL);
  });

  test("a new key asks the server again at once", async () => {
    const h = serverRig();
    await h.host.handlers["voice.status"]();
    h.token = "another-key";
    await h.host.handlers["voice.status"]();
    expect(h.asked.filter((a) => a.endsWith("/audio/voices"))).toHaveLength(2);
  });

  test("a preview is a clip for the asking tab in that voice, at most one per 3 s, and never counts toward the hourly cap", async () => {
    const h = serverRig({ maxPerHour: 1 });
    const a = await h.host.handlers["voice.preview"]({ voice: "M2" });
    expect(a.ok).toBe(true);
    expect(h.host.clip(a.id!)).not.toBeNull();
    expect(h.spoke.at(-1)).toEqual({ model: "tts-x", voice: "M2" });
    expect(h.browserClips).toEqual([]); // not broadcast to other tabs
    expect((await h.host.handlers["voice.preview"]({ voice: "F1" })).error).toContain("Wait");
    h.clock.t += 3000;
    expect((await h.host.handlers["voice.preview"]({ voice: "F1" })).ok).toBe(true);
    expect((await h.host.handlers["voice.status"]()).spokenThisHour).toBe(0);
    expect((await h.host.handlers["voice.test"]({ where: "computer" })).ok).toBe(true); // the cap of 1 is still free
  });

  test("a preview without a key or a voice name says so", async () => {
    const h = serverRig();
    expect((await h.host.handlers["voice.preview"]({})).ok).toBe(false);
    h.token = null;
    expect((await h.host.handlers["voice.preview"]({ voice: "F1" })).error).toBe("No speech key is stored yet");
  });

  test("voice.test where=here hands the clip to the asking tab without a ready tab or a broadcast", async () => {
    const h = serverRig();
    const r = await h.host.handlers["voice.test"]({ where: "here" });
    expect(r.ok).toBe(true);
    expect(h.host.clip(r.id!)).not.toBeNull();
    expect(h.browserClips).toEqual([]);
    expect((await h.host.handlers["voice.status"]()).spokenThisHour).toBe(1);
  });
});

describe("hardening", () => {
  test("a player that fails three times pauses voice, and failed attempts count toward the hourly cap", async () => {
    const h = rig({ play: async () => { throw new Error("audio player exited with 1"); } });
    for (const k of ["a", "b", "c", "d"]) {
      h.host.offerItem(ask(k));
      await h.host.flush();
    }
    expect(h.summaries).toHaveLength(3); // the fourth is paused
    expect(h.notices).toHaveLength(1);
    const cap = rig({ play: async () => { throw new Error("audio player exited with 1"); } }, { maxPerHour: 2 });
    for (const k of ["a", "b", "c"]) {
      cap.host.offerItem(ask(k));
      await cap.host.flush();
    }
    expect(cap.summaries).toHaveLength(2);
  });
  test("a push and a card for one done event are one; another manager's push keeps its own hold", async () => {
    const h = rig();
    h.host.offerItem({ kind: "done", text: "m1 selesai: Fitur login selesai", urgent: false, dedupe: "done:m1:1" });
    h.host.onCard("m1", { at: "t", state: "done", done: ["Fitur login selesai"], debt: [], next: [], open: 0 });
    await h.host.flush();
    expect(h.summaries[0]!.split("\n")).toHaveLength(1);
    const p = rig();
    p.host.offerItem({ kind: "done", text: "Satu", urgent: false, dedupe: "done:m1:1" });
    p.host.offerItem({ kind: "done", text: "Dua", urgent: false, dedupe: "done:m2:1" });
    await p.host.flush();
    expect(p.summaries[0]!.split("\n")).toHaveLength(2);
  });
  test("the engine's own notices are never spoken", async () => {
    const h = rig();
    h.host.offerItem({ kind: "failed", text: "Manager voice: the speech server is not answering; updates stay text only for now", urgent: true, dedupe: "n1" });
    await h.host.flush();
    expect(h.summaries).toHaveLength(0);
  });
  test("dispose aborts a running speech request", async () => {
    let aborted = false;
    const fetchHang = ((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener("abort", () => { aborted = true; rej(new DOMException("x", "AbortError")); }))) as unknown as typeof fetch;
    const h = rig({ fetch: fetchHang });
    h.host.offerItem(ask("a"));
    const p = h.host.flush();
    await Bun.sleep(30);
    h.host.dispose();
    await p;
    expect(aborted).toBe(true);
  });
});
