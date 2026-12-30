import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { createLiveSocket, type LiveDeps, SPEECH_LIVE_PATH } from "../src/server/speech.live.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { startSpeechServer } from "../src/speech/local/local.server.ts";
import type { Recognizer } from "../src/speech/local/local.types.ts";
import { lineWords } from "../src/speech/speech.line.ts";
import { cantHear, SAY } from "../src/speech/speech.listen.ts";
import { machineLang } from "../src/speech/speech.machine.lang.ts";
import type { LiveServerFrame, UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { createLiveWords, LIVE_WORDS, type LiveWire } from "../src/web/lib/live.words.ts";
import { oldConfig } from "./fixtures/speech/engine.fixture.ts";
import { FAKE_KEY, type FakeProvider, fakeProvider, until } from "./speech.live.fake.ts";
import { useTempHome } from "./test.home.ts";

// Live words written by this computer: when they are, and the relay to its engine. The engine is a stand-in; its door is the real one
// where the whole way is tried.

useTempHome();
const TOKEN = "s".repeat(64); // test-only dashboard token
const S1 = new Uint8Array(48_000); // one second of audio

let fake: FakeProvider;
let rows: UsageRow[];
let cfg: Config;
let have: string[]; // the languages whose listening files are here
let servers: { stop(force: boolean): unknown }[];
let port: number;

const files: LocalFiles = {
  here: (role, lang) => role === "listen" && have.includes(lang),
  fetch: () => { throw new Error("a download was started"); },
  state: () => ({ state: "missing", done: 0, total: 1 }),
};
const config = (live?: string, lang: string | null = "id", more: object = {}): Config => ({ speech: { ...(live ? { live } : {}), ...more }, ownerLanguage: lang }) as unknown as Config;

function serve(over: Partial<LiveDeps> = {}): void {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() }); // the port is part of the Origin check
  port = probe.port!;
  probe.stop(true);
  const relay = createLiveSocket({ token: TOKEN, readOnly: false }, port, {
    config: async () => cfg, usage: async (r) => void rows.push(r), engine: async () => ({ base: fake.base, key: FAKE_KEY }), ...over,
  });
  servers.push(Bun.serve({ hostname: "127.0.0.1", port, fetch: (req, server) => relay.upgrade(req, server as never), websocket: relay.websocket }));
}
beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  fake = fakeProvider();
  fake.corrects = ["tolong", "tolong cek surfer", "tolong cek server"];
  [rows, have, servers] = [[], ["id"], []];
  cfg = config();
});
afterEach(() => {
  process.env.CM_LOCAL_SPEECH = "off";
  for (const s of servers) s.stop(true);
  fake.stop();
});

const openPage = () => new WebSocket(`ws://127.0.0.1:${port}${SPEECH_LIVE_PATH}`, { headers: { Origin: `http://127.0.0.1:${port}` } } as unknown as string[]);
function page() {
  const ws = openPage();
  const frames: LiveServerFrame[] = [];
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token: TOKEN }));
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)) as LiveServerFrame);
  const of = <T extends LiveServerFrame["type"]>(type: T) => frames.filter((f): f is Extract<LiveServerFrame, { type: T }> => f.type === type);
  return { ws, frames, of, commit: () => ws.send(JSON.stringify({ type: "commit" })), ended: async () => { await until(() => of("end").length > 0, "an end"); return of("end")[0]!; } };
}
async function readyPage() {
  const p = page();
  await until(() => p.frames.length > 0, "an answer to hello");
  expect(p.frames[0]).toEqual({ type: "ready", model: "tinyasr-id-ms", by: "local" });
  return p;
}

describe("who writes the live words", () => {
  const now = (c: Config) => { const { source, onlyHere } = speechView(c, [], Date.now(), files).live!; return [source, onlyHere]; };

  test("this computer, once its files for the owner's language are here; until then nobody, and nothing is fetched", () => {
    have = [];
    expect(now(config())).toEqual(["local", "waiting"]);
    have = ["id"];
    expect(now(config())).toEqual(["local", "ready"]);
    have = [machineLang()];
    expect(now(config(undefined, null))).toEqual(["local", "ready"]); // no language said: the machine's
  });

  test("a language it doesn't know, English without the English files, and a computer that can't: nobody, never the browser", () => {
    expect(now(config(undefined, "fr"))).toEqual(["local", "waiting"]);
    expect(now(config(undefined, "en"))).toEqual(["local", "waiting"]);
    have = ["id", "en"];
    expect(now(config(undefined, "en"))).toEqual(["local", "ready"]);
    process.env.CM_LOCAL_SPEECH = "off";
    expect(now(config())).toEqual(["local", "waiting"]);
  });

  test("a choice saved before changes nothing", () => {
    for (const saved of ["browser", "openai", "server"]) expect(now(config(saved))).toEqual(["local", "ready"]);
  });
});

describe("a live session at this computer", () => {
  test("words come and correct themselves; with other services still saved only the engine is asked and it costs nothing, but its seconds are written down", async () => {
    cfg = oldConfig();
    serve();
    const p = await readyPage();
    for (let i = 0; i < 3; i++) p.ws.send(S1);
    p.commit();
    await until(() => p.of("final").length === 1, "the final text");
    expect(p.of("words").map((f) => f.text)).toEqual(["tolong", "tolong cek surfer", "tolong cek server"]);
    expect(p.of("final")).toEqual([{ type: "final", text: "tolong cek server.", bytes: 3 * S1.length }]);
    expect(fake.calls).toEqual([{ url: "/v1/realtime?intent=transcription", auth: `Bearer ${FAKE_KEY}` }]);
    expect(fake.updates[0]).toMatchObject({ audio: { input: { transcription: { model: "tinyasr-id-ms", language: "id" } } } });
    p.ws.close();
    await until(() => fake.open() === 0 && rows.length === 1, "the engine's line closed and the seconds written");
    expect(rows[0]).toMatchObject({ id: "local", role: "live", seconds: 3, usd: 0, model: "tinyasr-id-ms" });
    expect(JSON.stringify(rows)).not.toContain("tolong");
    expect(speechView(cfg, rows, Date.now(), files).live).toMatchObject({ usedUsd: 0, seconds: 0 }); // nothing was sent
  });

  test("a limit saved before does not stop it", async () => {
    rows = [{ at: new Date().toISOString(), id: "openai", role: "live", ok: true, usd: 50 }];
    cfg = config("openai", "id", { monthlyCapUsd: 0 });
    serve();
    const p = await readyPage();
    p.ws.send(S1);
    await until(() => p.of("words").length === 1, "words at the reached limit");
    p.ws.close();
  });

  test("a language it can't hear, or a computer that can't: said plainly, and nothing is opened", async () => {
    cfg = config("openai", "fr");
    serve();
    expect(await page().ended()).toEqual({ type: "end", code: "no-model", why: cantHear("fr") });
    process.env.CM_LOCAL_SPEECH = "off";
    cfg = config("openai");
    expect(await page().ended()).toEqual({ type: "end", code: "no-model", why: SAY.cantHere });
    expect(fake.calls).toHaveLength(0);
  });

  test("a second tab: the first is told it was replaced, and only one session stays at the engine", async () => {
    serve();
    const a = await readyPage();
    a.ws.send(S1);
    const b = await readyPage();
    expect((await a.ended()).code).toBe("replaced");
    await until(() => fake.open() === 1, "one session at the engine");
    expect(b.of("end")).toHaveLength(0);
    b.ws.close();
    await until(() => fake.open() === 0, "no session stays once the page is gone");
  });

  test("a minute of quiet and the longest time end it after the final text", async () => {
    for (const [limits, code] of [[{ idleMs: 60 }, "idle"], [{ maxMs: 150 }, "max"]] as const) {
      serve({ limits });
      const p = await readyPage();
      p.ws.send(S1);
      expect((await p.ended()).code).toBe(code);
      expect(p.of("final")).toHaveLength(1);
    }
  });

  test("the page left while the engine was starting: no session is opened", async () => {
    let up!: () => void;
    let asked = false;
    serve({ engine: () => { asked = true; return new Promise((r) => { up = () => r({ base: fake.base, key: FAKE_KEY }); }); } });
    const p = page();
    await until(() => asked, "the engine asked for");
    p.ws.close();
    await until(() => p.ws.readyState === WebSocket.CLOSED, "the page's line closed");
    await Bun.sleep(20);
    up();
    await Bun.sleep(30);
    expect(fake.calls).toHaveLength(0);
  });

  test("the engine can't start, is killed, or is too busy: it ends in plain words with no spoken word in the log, and the next one works", async () => {
    const logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
    try {
      let starts = 0;
      serve({ engine: async () => { if (!starts++) throw new Error("no room"); return { base: fake.base, key: FAKE_KEY }; } });
      expect(await page().ended()).toMatchObject({ code: "provider", why: "it could not start" });
      fake.mode = { dropAt: 2 };
      const p = await readyPage();
      p.ws.send(S1); p.ws.send(S1);
      expect(await p.ended()).toMatchObject({ code: "provider", why: "the connection to this computer dropped" });
      fake.mode = { error: "too_slow" };
      expect(await page().ended()).toMatchObject({ code: "provider", why: "this computer is too busy to keep up" });
      fake.mode = {};
      (await readyPage()).ws.close();
      expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toMatch(new RegExp(`tolong|${FAKE_KEY}`));
    } finally {
      for (const l of logs) l.mockRestore();
    }
  });

  test("every reason speaks of this computer, never of a server or a key", () => {
    const w = lineWords("local", "tinyasr-id-ms");
    for (const why of [w.closedEarly, w.notOpened("Expected 101 status code: 401"), w.notReady(true), w.error("failed"), w.error("too_slow")]) {
      expect(why).toContain("this computer");
      expect(why).not.toMatch(/server|key|OpenAI/);
    }
  });
});

describe("the whole way: the page, the relay and the engine's own door", () => {
  /** Writes as many "kata" as whole seconds came, and corrects the last one; silence of all zeros has no words. */
  function engine() {
    let open = 0;
    const live: Recognizer["live"] = async (_, onWords) => {
      let n = 0;
      open++;
      return {
        async push(sound) { if (sound.some((v) => v !== 0)) onWords(`${"kata ".repeat(++n)}lagi`); },
        async commit() { const text = "kata ".repeat(n).trim(); n = 0; return text; },
        close() { open--; },
      };
    };
    const server = startSpeechServer({ recognizer: { transcribe: async () => "", live, warm: async () => {}, close() {} }, token: "engine-token", version: "1" });
    servers.push({ stop: () => server.stop() });
    return { address: async () => ({ base: `http://127.0.0.1:${server.port}/v1`, key: "engine-token" }), open: () => open };
  }
  async function speaking() {
    let give!: (pcm: Uint8Array<ArrayBuffer>) => void;
    let from: number | null = null;
    const words = createLiveWords({ writer: "local", tap: async (on) => { give = on; return { close() {} }; }, token: async () => TOKEN, wire: () => openPage() as unknown as LiveWire });
    const seen: string[] = [];
    const fails: string[] = [];
    words.start((t) => seen.push(t), (why) => fails.push(why));
    await Bun.sleep(LIVE_WORDS.preRollMs + 20);
    from = Date.now();
    words.hear({ quiet: () => 0, segments: () => [{ from: from!, to: Date.now() }] });
    return { words, seen, fails, say: (value: number) => give(new Uint8Array(new Int16Array(24_000).fill(value).buffer)) };
  }

  test("two recordings: each shows its corrected words once and ends with its own final text", async () => {
    const e = engine();
    serve({ engine: e.address });
    for (const seconds of [3, 1]) {
      const r = await speaking();
      for (let i = 0; i < seconds; i++) r.say(1_000);
      const last = `${"kata ".repeat(seconds)}lagi`;
      await until(() => r.seen.at(-1) === last, "all live words");
      r.words.stop();
      expect(await r.words.final()).toBe("kata ".repeat(seconds).trim());
      expect([r.words.by, r.fails]).toEqual(["local", []]);
      await until(() => e.open() === 0, "no session stays");
    }
  });

  test("two turns in one session: two final texts, nothing of the first in the second", async () => {
    const e = engine();
    serve({ engine: e.address });
    const p = await readyPage();
    const loud = new Uint8Array(new Int16Array(24_000).fill(1_000).buffer);
    p.ws.send(loud); p.ws.send(loud); p.commit();
    await until(() => p.of("final").length === 1, "the first final text");
    const before = p.of("words").length;
    p.ws.send(loud); p.commit();
    await until(() => p.of("final").length === 2, "the second final text");
    expect(p.of("final").map((f) => f.text)).toEqual(["kata kata", "kata"]);
    expect(p.of("words").slice(before).map((f) => f.text)).toEqual(["kata lagi"]);
    p.ws.close();
  });

  test("only silence: no words, and the recording goes the usual way", async () => {
    const e = engine();
    serve({ engine: e.address });
    const r = await speaking();
    r.say(0);
    await until(() => e.open() === 1, "a session");
    r.words.stop();
    expect(await r.words.final()).toBeNull();
    expect(r.seen.filter(Boolean)).toEqual([]);
  });
});
