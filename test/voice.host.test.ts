import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import type { Card } from "../src/board/board.types.ts";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { SAY } from "../src/speech/speech.listen.ts";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { DEFAULT_MODEL, FALLBACK_VOICES, VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { startVoice, type VoiceDeps } from "../src/voice/voice.host.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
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
    requests: [] as { url: string; input: string; voice: string; auth: string | null }[],
    played: [] as { file: string; mode: number; exists: boolean }[],
    browserClips: [] as { id: string; text: string; at: number; managerId?: string }[],
    status: 200,
    facts: { ...IDLE } as typeof IDLE,
    token: "" as string | null,
    quiet: false,
    ownerAt: null as number | null,
  };
  const run: OneshotRun = async (_a, o) => {
    r.summaries.push(o.stdin);
    return { code: 0, stdout: JSON.stringify({ structured_output: { speech: "Satu kabar. Dua kabar." }, total_cost_usd: 0.001 }), stderr: "" };
  };
  const fetchFake = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { input: string; voice: string };
    r.requests.push({ url, input: body.input, voice: body.voice, auth: new Headers(init.headers).get("authorization") });
    return r.status === 200 ? new Response(new Uint8Array([1, 2, 3])) : new Response("x", { status: r.status });
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, ...settings }),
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
    speech: { builtIn: null, files: fakeFiles() },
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
    expect(h.requests.every((q) => q.url === `${LOCAL_BASE}/audio/speech` && q.auth === null)).toBe(true); // this computer's engine, without any key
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
  let here = false;
  const files: LocalFiles = { here: () => here, fetch: () => undefined, state: () => ({ state: "fetching", done: 1_000_000, total: 145_000_000 }) };
  const h = rig({ speech: { builtIn: null, files } });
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
  test("nothing on this computer can speak", async () => {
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
  // Until T-2345: 32 clips and 10 minutes, which lost the next clip of a long report, or of one he had paused.
  test("clips are kept for an hour and up to a size, however many; the oldest go when it is full", async () => {
    let t = 0;
    const { createClips, CLIP_MAX_BYTES, CLIP_TTL_MS } = await import("../src/voice/voice.clips.ts");
    expect(CLIP_TTL_MS).toBe(60 * 60_000);
    expect(CLIP_MAX_BYTES).toBeGreaterThan((20_000 * 76 * 88_000) / 1000); // the longest message at 76 ms a character, 88 KB of WAV a second
    const s = createClips(() => t, undefined, 100);
    const ids = Array.from({ length: 100 }, (_, i) => s.put(new Uint8Array([i])));
    expect(ids.every((id) => s.get(id) !== null)).toBe(true);
    expect(new Set(ids).size).toBe(100);
    const big = s.put(new Uint8Array(3)); // room for it is made by the three oldest
    expect(ids.map((id) => s.get(id) !== null).indexOf(true)).toBe(3);
    t += CLIP_TTL_MS - 1;
    expect(s.get(big)).toHaveLength(3);
    t += 1;
    expect(s.get(big)).toBeNull();
    const full = Array.from({ length: 100 }, () => s.put(new Uint8Array(1))); // expired ones take no room
    expect(s.get(full[0]!)).not.toBeNull();
  });
});

describe("failures", () => {
  test("a failing engine is retried once, pauses after three failed updates with one notice, and the next success takes it back", async () => {
    const h = rig();
    h.status = 500;
    const say = async (k: string) => {
      h.host.offerItem(ask(k));
      await h.host.flush();
      return h.requests.filter((q) => q.input === "Satu kabar.").length; // the sentence after it is made at the same time
    };
    expect([await say("a"), await say("b"), await say("c"), await say("d")]).toEqual([2, 4, 6, 6]); // the fourth is paused
    expect(h.notices).toEqual(["Manager voice: this computer's voice is not answering; updates stay text only for now"]);
    h.clock.t += 16 * MIN;
    h.status = 200;
    await say("e");
    expect(h.played).toHaveLength(2);
    expect([h.withdrawn, h.notices.length]).toEqual([1, 1]);
    h.host.dispose();
  });
  test("a failing engine: the voice of macOS speaks at once without a retry, with one plain notice that goes away again", async () => {
    const own: string[] = [];
    const rows: UsageRow[] = [];
    const builtIn: MacVoice = { speak: async (input) => (own.push(input), new Uint8Array([4, 5, 6])), lacks: async () => false };
    const h = rig({ speech: { builtIn, files: fakeFiles(), usage: (r) => void rows.push(r) } });
    h.status = 500;
    h.host.offerItem(ask("a"));
    await h.host.flush();
    expect(h.played).toHaveLength(2);
    expect(own).toEqual(["Satu kabar.", "Dua kabar."]);
    expect(h.requests.map((q) => q.input)).toEqual(["Satu kabar.", "Dua kabar."]); // one per sentence, no retry
    expect(h.notices).toEqual(["Manager voice: This computer's own voice is not answering; the built-in voice of macOS speaks meanwhile."]);
    expect(rows.map((r) => [r.id, r.ok])).toEqual([["local", false], ["local", false]]);
    h.status = 200;
    h.clock.t += 10 * MIN; // past the 5 minutes it rests after two failures
    h.host.offerItem(ask("b"));
    await h.host.flush();
    expect([own.length, h.withdrawn]).toEqual([2, 1]);
    expect(rows.filter((r) => r.ok).map((r) => [r.id, r.chars, r.usd])).toEqual([["local", 11, 0], ["local", 10, 0]]);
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
  test("voice.test without a named place goes where a reply would: the open page, nowhere when voice is off there; this Mac by name stays this Mac", async () => {
    const h = rig();
    const again = (a: { where?: string } = {}) => { h.clock.t += 11_000; return h.host.handlers["voice.test"](a); };
    await h.host.handlers["voice.pages"]({ open: 1, on: 1 });
    expect((await again()).ok).toBe(true);
    expect([h.browserClips.length, h.played.length]).toEqual([1, 0]);
    await h.host.handlers["voice.pages"]({ open: 1, on: 0 });
    expect(await again()).toMatchObject({ ok: false, error: "voice is off in the open dashboard page" });
    expect([h.browserClips.length, h.played.length]).toEqual([1, 0]);
    expect((await again({ where: "computer" })).ok).toBe(true);
    expect(h.played.length).toBeGreaterThan(0);
  });
  test("a failed voice.test returns the error and its kind, and Last problem shows it", async () => {
    const h = rig();
    h.status = 500;
    const a = await h.host.handlers["voice.test"]({ where: "computer" });
    expect(a).toMatchObject({ ok: false, kind: "server" });
    expect(a.error).toBeTruthy();
    const s = await h.host.handlers["voice.status"]();
    expect(s.lastError).toBe(a.error!);
    expect(s.lastErrorKind).toBe("server");
  });
  test("a voice.test where nothing can speak says so and leaves no last problem", async () => {
    const h = rig();
    h.token = null;
    const a = await h.host.handlers["voice.test"]({ where: "computer" });
    expect(a).toEqual({ ok: false, ms: 0, error: SAY.cantHere });
    expect(await h.host.handlers["voice.status"]()).toMatchObject({ token: false, lastError: null });
  });
  test("voice.status says that this computer can speak, and voice.seen keeps updates as text", async () => {
    const h = rig();
    await h.host.handlers["voice.seen"]({});
    const s = await h.host.handlers["voice.status"]();
    expect(s.token).toBe(true);
    expect(s.route).toBe("text");
    expect(s).toMatchObject({ voices: [...FALLBACK_VOICES], models: [DEFAULT_MODEL], model: DEFAULT_MODEL });
    expect(h.requests).toEqual([]); // the voices are known without asking anything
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

describe("previewing voices (T-696)", () => {
  test("a preview is a clip for the asking tab in that voice, at most one per 3 s, and never counts toward the hourly cap", async () => {
    const h = rig({}, { maxPerHour: 1 });
    const a = await h.host.handlers["voice.preview"]({ voice: "M2" });
    expect(a.ok).toBe(true);
    expect(h.host.clip(a.id!)).not.toBeNull();
    expect(h.requests.at(-1)).toMatchObject({ url: `${LOCAL_BASE}/audio/speech`, voice: "M2" });
    expect(h.browserClips).toEqual([]); // not broadcast to other tabs
    expect((await h.host.handlers["voice.preview"]({ voice: "F1" })).error).toContain("Wait");
    h.clock.t += 3000;
    expect((await h.host.handlers["voice.preview"]({ voice: "F1" })).ok).toBe(true);
    expect((await h.host.handlers["voice.status"]()).spokenThisHour).toBe(0);
    expect((await h.host.handlers["voice.test"]({ where: "computer" })).ok).toBe(true); // the cap of 1 is still free
  });

  test("a preview without a voice name, or where nothing can speak, says so", async () => {
    const h = rig();
    expect((await h.host.handlers["voice.preview"]({})).ok).toBe(false);
    h.token = null;
    expect((await h.host.handlers["voice.preview"]({ voice: "F1" })).error).toBe(SAY.cantHere);
  });

  test("voice.test where=here hands the clip to the asking tab without a ready tab or a broadcast", async () => {
    const h = rig();
    const r = await h.host.handlers["voice.test"]({ where: "here" });
    expect(r.ok).toBe(true);
    expect(h.host.clip(r.id!)).not.toBeNull();
    expect(h.browserClips).toEqual([]);
    expect((await h.host.handlers["voice.status"]()).spokenThisHour).toBe(1);
  });
});

describe("a clip of another Mac on this computer", () => {
  const sound = new Uint8Array([1, 2, 3]);
  test("one after the other, each from a private file that is removed, and `started` when it sounds", async () => {
    const log: string[] = [];
    const ends: (() => void)[] = [];
    const h = rig({ play: (file) => { h.played.push({ file, mode: statSync(file).mode & 0o777, exists: true }); return new Promise((r) => void ends.push(r)); } });
    const a = h.host.playClip(sound, "m4a", () => void log.push("a")), b = h.host.playClip(sound, "wav", () => void log.push("b"));
    await Bun.sleep(5);
    expect(log).toEqual(["a"]);
    ends[0]!();
    await a.done;
    await Bun.sleep(5);
    expect(log).toEqual(["a", "b"]);
    ends[1]!();
    await b.done;
    expect(h.played.map((p) => [p.mode, p.file.split(".").at(-1), existsSync(p.file)])).toEqual([[0o600, "m4a", false], [0o600, "wav", false]]);
  });

  test("stopped: it ends at once, one that still waits never sounds, and the next one does", async () => {
    const log: string[] = [];
    const h = rig({ play: () => new Promise(() => {}) });
    const a = h.host.playClip(sound, "mp3", () => void log.push("a")), b = h.host.playClip(sound, "mp3", () => void log.push("b"));
    await Bun.sleep(5);
    b.stop();
    a.stop();
    await Promise.all([a.done, b.done]);
    h.host.playClip(sound, "mp3", () => void log.push("c"));
    await Bun.sleep(5);
    expect(log).toEqual(["a", "c"]);
  });

  test("a player that fails is told to the caller and does not pause this Mac's own voice", async () => {
    const h = rig({ play: async () => { throw new Error("audio player exited with 1"); } });
    await expect(h.host.playClip(sound, "mp3", () => {}).done).rejects.toThrow("exited with 1");
    expect(h.notices).toEqual([]);
  });

  test("a conversation page is known while the dashboard says so", async () => {
    const h = rig();
    expect([h.host.canPlay(), h.host.talking()]).toEqual([true, false]);
    await h.host.handlers["voice.pages"]({ open: 1, on: 1, talk: true });
    expect(h.host.talking()).toBe(true);
    await h.host.handlers["voice.pages"]({ open: 1, on: 1 });
    expect(h.host.talking()).toBe(false);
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
    h.host.offerItem({ kind: "failed", text: "Manager voice: this computer's voice is not answering;updates stay text only for now", urgent: true, dedupe: "n1" });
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
