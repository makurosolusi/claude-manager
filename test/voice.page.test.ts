import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { stoppedVoice } from "../src/host/host.voice.ts";
import { hostCall } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { makeVoiceModule } from "../src/server/voice.api.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { startVoice, type BrowserClip } from "../src/voice/voice.host.ts";
import { BEST_WAIT_MS, createPageArbiter, pageVerbs, QUIET_MS, type PageReport } from "../src/voice/voice.page.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { ClipPlayer, fetchClip, onVoiceEvent, resetVoiceBrowser, type AudioLike, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { leaveVoice, PAGE_ID } from "../src/web/lib/voice.client.ts";
import { speechActive, stopAllSpeech } from "../src/web/lib/voice.stop.ts";
import { useTempHome } from "./test.home.ts";

// One dashboard page reads each spoken reply aloud, however many are open.

const settle = async () => { for (let i = 0; i < 20; i++) await Bun.sleep(0); };

/** The arbiter on a hand-moved clock; `wait` stays pending until `elapse`. */
function rig() {
  const clock = { t: 1_000_000 };
  const waits: { ms: number; done: () => void }[] = [];
  const a = createPageArbiter({ now: () => clock.t, wait: (ms) => new Promise<void>((done) => void waits.push({ ms, done })) });
  const see = (page: string, over: PageReport = {}) => { clock.t += 1; a.seen({ page, visible: true, audio: true, input: true, ...over }); };
  const say = (id: string, turn = "t1") => a.announced({ id, turn, managerId: "m1" });
  const elapse = () => { for (const w of waits.splice(0)) w.done(); };
  return { a, clock, waits, see, say, elapse };
}

describe("which page reads a reply", () => {
  test("the page used last gets every clip of the turn, the other none, and neither waits", async () => {
    const r = rig();
    r.see("A");
    r.see("B");
    for (const id of ["c1", "c2"]) r.say(id);
    expect(await r.a.mayPlay("c1", "B")).toBe(true);
    expect(await r.a.mayPlay("c1", "A")).toBe(false);
    expect(await r.a.mayPlay("c2", "B")).toBe(true);
    expect(await r.a.mayPlay("c2", "A")).toBe(false);
    expect(r.waits).toHaveLength(0);
  });
  test("another page asking first waits, and loses when the best one asks", async () => {
    const r = rig();
    r.see("A");
    r.see("B");
    r.say("c1");
    const first = r.a.mayPlay("c1", "A");
    expect(r.waits.map((w) => w.ms)).toEqual([BEST_WAIT_MS]);
    expect(await r.a.mayPlay("c1", "B")).toBe(true);
    r.elapse();
    expect(await first).toBe(false);
  });
  test("a best page closed without a goodbye: the other takes over after the wait, then at once", async () => {
    const r = rig();
    r.see("A");
    r.see("B");
    r.say("c1");
    r.say("c2");
    const first = r.a.mayPlay("c1", "A");
    r.elapse();
    expect(await first).toBe(true);
    expect(await r.a.mayPlay("c2", "A")).toBe(true);
    r.say("d1", "t2");
    expect(await r.a.mayPlay("d1", "A")).toBe(true);
    expect(r.waits).toHaveLength(0);
  });
  test("a reader that says goodbye hands the rest of the turn to the other page", async () => {
    const r = rig();
    r.see("A");
    r.see("B");
    r.say("c1");
    expect(await r.a.mayPlay("c1", "B")).toBe(true);
    r.a.seen({ page: "B", gone: true });
    r.say("c2");
    expect(await r.a.mayPlay("c2", "A")).toBe(true);
    expect(r.waits).toHaveLength(0);
  });
  test("a paused reader keeps the turn while clips wait unfetched", async () => {
    const r = rig();
    r.see("B");
    r.say("c1");
    expect(await r.a.mayPlay("c1", "B")).toBe(true);
    for (const id of ["c2", "c3", "c4"]) r.say(id);
    r.clock.t += 5 * 60_000;
    r.see("A");
    r.say("c5");
    const other = r.a.mayPlay("c5", "A");
    r.elapse();
    expect(await other).toBe(false);
  });
  test("all fetched and quiet: the page he uses now reads on", async () => {
    const r = rig();
    r.see("B");
    r.say("c1");
    expect(await r.a.mayPlay("c1", "B")).toBe(true);
    r.clock.t += QUIET_MS + 1000;
    r.see("A");
    r.say("c2");
    expect(await r.a.mayPlay("c2", "A")).toBe(true);
    expect(await r.a.mayPlay("c2", "B")).toBe(false);
  });
  test("one page never waits; the same page may ask twice", async () => {
    const r = rig();
    r.see("A", { visible: false, audio: false });
    r.say("c1");
    expect(await r.a.mayPlay("c1", "A")).toBe(true);
    expect(await r.a.mayPlay("c1", "A")).toBe(true);
    expect(r.waits).toHaveLength(0);
  });
  test("a page that can play beats a blocked one, and a live conversation beats both", async () => {
    const r = rig();
    r.see("B");
    r.see("A", { audio: false });
    r.say("c1");
    const blocked = r.a.mayPlay("c1", "A");
    expect(await r.a.mayPlay("c1", "B")).toBe(true);
    r.elapse();
    expect(await blocked).toBe(false);
    r.see("C", { talk: true, visible: false });
    r.see("B");
    r.say("d1", "t2");
    expect(await r.a.mayPlay("d1", "C")).toBe(true);
    expect(await r.a.mayPlay("d1", "B")).toBe(false);
  });
  test("a reader that can no longer play loses the turn", async () => {
    const r = rig();
    r.see("A");
    r.see("B");
    r.say("c1");
    expect(await r.a.mayPlay("c1", "B")).toBe(true);
    r.see("B", { audio: false });
    r.say("c2");
    expect(await r.a.mayPlay("c2", "A")).toBe(true);
  });
  test("an unknown clip is allowed, with or without a page; a clip without a turn belongs to its manager", async () => {
    const r = rig();
    r.see("B");
    expect(await r.a.mayPlay("preview", "A")).toBe(true);
    expect(await r.a.mayPlay("preview", undefined)).toBe(true);
    r.a.announced({ id: "n1", managerId: "m1" });
    expect(await r.a.mayPlay("n1", "B")).toBe(true);
    r.a.announced({ id: "n2", managerId: "m1" });
    expect(await r.a.mayPlay("n2", "A")).toBe(false);
  });
  test("an old page, without an id, is refused while a page that can play is known, and takes nothing from it", async () => {
    const r = rig();
    r.see("A");
    r.say("c1");
    expect(await r.a.mayPlay("c1", undefined)).toBe(false);
    expect(await r.a.mayPlay("c1", "not a page")).toBe(false);
    expect(await r.a.mayPlay("c1", "A")).toBe(true);
    expect(await r.a.mayPlay("c1", undefined)).toBe(false);
    expect(r.waits).toHaveLength(0);
  });
  test("with no page that can play, an old page reads a turn that has no reader, and not one that has", async () => {
    const r = rig();
    r.say("c1");
    expect(await r.a.mayPlay("c1", undefined)).toBe(true);
    expect(await r.a.mayPlay("c1", undefined)).toBe(true);
    r.see("A", { audio: false });
    expect(await r.a.mayPlay("c1", undefined)).toBe(true);
    expect(await r.a.mayPlay("c1", "A")).toBe(true); // the old page took no turn
    expect(await r.a.mayPlay("c1", undefined)).toBe(false);
    r.see("B");
    r.a.seen({ page: "B", gone: true });
    r.say("d1", "t2");
    expect(await r.a.mayPlay("d1", undefined)).toBe(true);
  });
});

test("the page's goodbye is sent with keepalive and its id; a clip is asked for with the same id", async () => {
  const real = globalThis.fetch;
  const sent: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/session") return Response.json({ token: "page-test" });
    sent.push({ url, init });
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  try {
    resetSession();
    await fetchClip("c1");
    leaveVoice();
    await settle();
  } finally {
    globalThis.fetch = real;
    resetSession();
  }
  expect(PAGE_ID).toMatch(/^[\w-]{1,64}$/);
  expect(sent[0]!.url).toBe(`/api/voice/clip/c1?page=${PAGE_ID}`);
  expect(sent[1]!.init.keepalive).toBe(true);
  expect(JSON.parse(String(sent[1]!.init.body))).toEqual({ visible: false, audio: false, input: false, page: PAGE_ID, gone: true });
});

// Two pages' real clip players over the voice host's own clips and the dashboard's clip road.
const PORT = 4173;
const SESSION = "p".repeat(64);

async function twoPages(arbitrate: boolean) {
  const arbiter = createPageArbiter({ now: Date.now, wait: (ms) => Bun.sleep(ms) });
  const players: ClipPlayer[] = [];
  const run: OneshotRun = async () => ({ code: 0, stdout: JSON.stringify({ structured_output: { speech: "Semua tes di proyek aplikasi sudah lulus tanpa satu pun kegagalan sejak perbaikan terakhir pagi ini. Sekarang tinggal menunggu persetujuan Anda sebelum versi baru itu dirilis kepada semua pengguna." }, total_cost_usd: 0 }), stderr: "" });
  const events: BrowserClip[] = [];
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, baseUrl: "http://127.0.0.1:9/v1", where: "browser", whenPresent: true }),
    token: async () => "k", lang: () => "id", quiet: () => false, telegram: { ownerActiveAt: () => null },
    toBrowser: (c) => { arbiter.announced(c); events.push(c); for (const p of players) p.enqueue(c); },
    nameOf: () => "Mgr", isChat: () => true, notice: () => {}, withdraw: () => {}, log: () => {},
    claudeBin: "claude", model: "haiku", volume: () => 0.5, timing: { batchMs: 3_600_000, urgentMs: 3_600_000, retryMs: 0 },
    fetch: (async () => new Response(new Uint8Array([1, 2, 3]))) as unknown as typeof fetch,
    run, probe: async () => ({ hidIdleMs: 0, locked: false, mediaAwake: false }), play: async () => {}, canPlay: () => false,
  });
  const handlers = arbitrate ? { ...host.handlers, ...pageVerbs(arbiter, host.handlers["voice.seen"], host.handlers["voice.clip"]) } : host.handlers;
  const api = makeVoiceModule(async (req: HostCall) => (handlers[req.verb as "voice.clip"] as (a: unknown) => Promise<unknown>)(req.args));
  const counts: Record<string, number> = {};
  const headers = { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" };
  for (const page of ["A", "B"]) {
    const audio: AudioLike = { src: "", onended: null, onerror: null, play() { counts[page] = (counts[page] ?? 0) + 1; queueMicrotask(() => audio.onended?.(new Event("ended"))); return Promise.resolve(); } };
    players.push(new ClipPlayer({
      audio, makeUrl: () => "blob:x", revoke: () => {},
      fetchClip: async (id) => {
        const req = new Request(`http://127.0.0.1:${PORT}/api/voice/clip/${id}?page=${page}`, { headers });
        const res = (await api.read(null as unknown as Database, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!;
        return res.ok ? res.blob() : null;
      },
    }));
    const req = new Request(`http://127.0.0.1:${PORT}/api/voice/seen`, { method: "POST", headers, body: JSON.stringify({ visible: true, audio: true, input: true, page }) });
    expect((await api.write(req, null as unknown as Database, "/api/voice/seen", { readOnly: false, token: SESSION }, PORT)).status).toBe(200);
    await Bun.sleep(2); // B is the one used last
  }
  for (const dedupe of ["q1", "q2"]) {
    host.offerItem({ kind: "questions", text: `Boleh deploy ${dedupe}?`, urgent: true, dedupe });
    await host.flush();
  }
  for (let i = 0; i < 100 && (counts.A ?? 0) + (counts.B ?? 0) < (arbitrate ? 2 : 4); i++) await Bun.sleep(5);
  await settle();
  for (const p of players) p.dispose();
  host.dispose();
  return { counts, sentences: events.filter((e) => !e.end && !e.stop).length };
}

describe("two open pages", () => {
  afterEach(() => resetVoiceBrowser());
  test("each sentence is played once, by the page used last", async () => {
    expect(await twoPages(true)).toEqual({ sentences: 2, counts: { B: 2 } });
  });
  test("without the arbiter both pages play it (the fault this guards)", async () => {
    expect(await twoPages(false)).toEqual({ sentences: 2, counts: { A: 2, B: 2 } });
  });
});

describe("the page another one reads for", () => {
  afterEach(() => resetVoiceBrowser());
  const clip = (id: string, seq: number): VoiceEvent => ({ type: "voice", id, text: "kabar", at: 1, managerId: "m1", turn: "t1", seq });

  test("once refused, nothing speaks there: no Stop button while clips are asked for or the turn is open, and a stop finds nothing", async () => {
    let played = 0;
    const audio: AudioLike = { src: "", onended: null, onerror: null, play: () => (played++, Promise.resolve()) };
    const asked: ((b: Blob | null) => void)[] = []; // one per fetch, answered in order
    const give = (b: Blob | null) => asked.shift()!(b);
    const player = new ClipPlayer({ audio, fetchClip: () => new Promise((r) => void asked.push(r)) });
    for (const seq of [0, 1]) onVoiceEvent(clip(`c${seq}`, seq), { visible: true, enqueue: (c) => player.enqueue(c), toast: () => {} });
    give(null); // the page learns that another one reads
    await settle();
    expect(speechActive()).toBe(false); // the second clip is still being asked for
    give(null);
    await settle();
    expect(speechActive()).toBe(false); // the turn is still open
    onVoiceEvent(clip("c2", 2), { visible: true, enqueue: (c) => player.enqueue(c), toast: () => {} });
    expect(speechActive()).toBe(false);
    give(null);
    await settle();
    expect(stopAllSpeech({ host: false })).toBe(false);
    expect(played).toBe(0);
    player.dispose();
  });
});

describe("the real host", () => {
  let daemon: DaemonHandle | undefined;
  afterEach(async () => { await daemon?.shutdown("test"); daemon = undefined; });
  const home = useTempHome();

  test("the host's own voice verbs give an announced clip to one page", async () => {
    let announce!: (c: BrowserClip) => void;
    daemon = await startManagerHost({
      settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 }, claudeVersion: async () => MIN_CLAUDE, registry: { claudeBin: ["false"], env: { HOME: home.home } },
      voice: { start: (d) => { announce = d.toBrowser; const v = stoppedVoice("test"); return { ...v, handlers: { ...v.handlers, "voice.clip": async () => "bXAz" } }; } },
    });
    for (const page of ["A", "B"]) {
      await hostCall({ verb: "voice.seen", args: { visible: true, audio: true, input: true, page } });
      await Bun.sleep(5);
    }
    announce({ id: "c1", text: "kabar", at: 1, turn: "t1" });
    expect(await hostCall<string | null>({ verb: "voice.clip", args: { id: "c1", page: "B" } })).toBe("bXAz");
    expect(await hostCall<string | null>({ verb: "voice.clip", args: { id: "c1", page: "A" } })).toBeNull();
  }, 60_000);
});
