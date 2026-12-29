import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { dashboardCommand } from "../src/commands/dashboard.command.ts";
import type { Config } from "../src/config/config.store.ts";
import { markActor } from "../src/server/access.guard.ts";
import { gatedFetch, serveDashboard } from "../src/server/dashboard.serve.ts";
import type { WsData } from "../src/server/managers.ws.ts";
import { createLiveSocket, LIVE_FRAME_MAX, type LiveDeps, SPEECH_LIVE_PATH } from "../src/server/speech.live.ts";
import { resetModelCache } from "../src/speech/speech.models.fetch.ts";
import type { LiveServerFrame, UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { createLiveWords, LIVE_WORDS, type LiveWire } from "../src/web/lib/live.words.ts";
import { FAKE_KEY, type FakeProvider, fakeProvider, until } from "./speech.live.fake.ts";
import { useTempHome } from "./test.home.ts";
import { sigintHandlers, stopAddedSigint } from "./test.sigint.ts";

// The live transcription relay (src/server/speech.live.ts) against a local fake provider: who may open it, what is sent on, the cost, the cap
// and every way it ends.

useTempHome();
const TOKEN = "s".repeat(64); // test-only dashboard token
const S1 = new Uint8Array(48_000); // one second of audio
const PER_S = 0.017 / 60;

let fake: FakeProvider;
let rows: UsageRow[];
let cfg: Config;
let key: string | null;
let dash: ReturnType<typeof serveDashboard>;
let port: number;
let relay: ReturnType<typeof createLiveSocket>;
let writes: () => void;

function serve(over: Partial<LiveDeps> = {}): void {
  // The port is part of the Origin check, so one is reserved first.
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  port = probe.port!;
  probe.stop(true);
  relay = createLiveSocket({ token: TOKEN, readOnly: false }, port, {
    config: async () => cfg, key: async () => key, rows: async () => rows, usage: async (r) => { writes(); rows.push(r); }, base: fake.base, ...over,
  });
  const inner = (req: Request, server: Parameters<typeof relay.upgrade>[1]) => (new URL(req.url).pathname === SPEECH_LIVE_PATH ? relay.upgrade(req, server) : new Response("other"));
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  dash = serveDashboard({
    hostname: "127.0.0.1", port, fetch: gatedFetch(inner, { bind: "127.0.0.1", port, hosts, origins: hosts.map((h) => `http://${h}`), proxyHosts: [] }),
    websocket: { message() {} } as Bun.WebSocketHandler<WsData>, live: relay.websocket,
  });
}
beforeEach(() => {
  resetModelCache();
  fake = fakeProvider();
  rows = [];
  cfg = { speech: { live: "openai" }, ownerLanguage: "id" } as unknown as Config;
  key = FAKE_KEY;
  writes = () => {};
});
afterEach(() => { dash?.stop(true); fake.stop(); });

interface Page { ws: WebSocket; frames: LiveServerFrame[]; end: () => (LiveServerFrame & { type: "end" }) | undefined; closed: () => boolean; text: () => string }
function page(hello: string | null = TOKEN, origin = `http://127.0.0.1:${port}`): Page {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${SPEECH_LIVE_PATH}`, { headers: { Origin: origin } } as unknown as string[]);
  const frames: LiveServerFrame[] = [];
  let closed = false;
  ws.onopen = () => { if (hello !== null) ws.send(JSON.stringify({ type: "hello", token: hello })); };
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)) as LiveServerFrame);
  ws.onclose = () => { closed = true; };
  return { ws, frames, closed: () => closed, end: () => frames.find((f) => f.type === "end"), text: () => frames.map((f) => (f.type === "delta" ? f.text : "")).join("") };
}
async function readyPage(by: "openai" | "server" = "openai"): Promise<Page> {
  const p = page();
  await until(() => p.frames.length > 0, "an answer to hello");
  expect(p.frames[0]).toEqual({ type: "ready", model: "gpt-live-transcribe", by });
  return p;
}
const commit = (p: Page) => p.ws.send(JSON.stringify({ type: "commit" }));
const ended = async (p: Page) => { await until(() => p.end() !== undefined, "an end"); return p.end()!; };

describe("a live session", () => {
  test("words come while the owner speaks, then the final text; the model streams and the key stays on the host", async () => {
    serve();
    const p = await readyPage();
    p.ws.send(S1.slice(0, 1920));
    p.ws.send(S1.slice(0, 1920));
    await until(() => p.text() === "tolong cek ", "two words, before any commit");
    expect(fake.commits).toBe(0);
    commit(p);
    await until(() => p.frames.some((f) => f.type === "final"), "the final text");
    expect(p.frames.at(-1)).toEqual({ type: "final", text: "tolong cek.", bytes: 3840 });
    expect(fake.calls).toEqual([{ url: "/v1/realtime?intent=transcription", auth: `Bearer ${FAKE_KEY}` }]);
    expect(fake.updates).toEqual([{ type: "transcription", audio: { input: {
      format: { type: "audio/pcm", rate: 24_000 }, transcription: { model: "gpt-live-transcribe", languages: ["id"] }, turn_detection: null } } }]);
    expect(JSON.stringify(p.frames)).not.toContain(FAKE_KEY);
    p.ws.close();
    await until(() => fake.open() === 0 && rows.length === 1, "OpenAI's line closed and the cost written");
    expect(rows[0]).toMatchObject({ id: "openai", role: "live", ok: true, seconds: 0.08, model: "gpt-live-transcribe" });
    expect(rows[0]!.usd).toBeCloseTo(0.08 * PER_S, 10);
  });

  test("the page's own client through the relay: the whole message, every byte sent accounted for", async () => {
    serve();
    let give!: (pcm: Uint8Array<ArrayBuffer>) => void;
    let from: number | null = null;
    const words = createLiveWords({
      tap: async (on) => { give = on; return { close() {} }; }, token: async () => TOKEN,
      wire: () => new WebSocket(`ws://127.0.0.1:${port}${SPEECH_LIVE_PATH}`, { headers: { Origin: `http://127.0.0.1:${port}` } } as unknown as string[]) as unknown as LiveWire,
    });
    const seen: string[] = [];
    words.start((t) => seen.push(t), (why) => { throw new Error(why); });
    await Bun.sleep(LIVE_WORDS.preRollMs + 20);
    const vad = { quiet: () => (from === null ? null : 0), segments: () => (from === null ? [] : [{ from, to: Date.now() }]) };
    from = Date.now();
    words.hear(vad);
    for (let i = 0; i < 3; i++) give(S1.slice(0, 1920));
    await until(() => seen.at(-1) === "tolong cek server", "live words");
    words.stop();
    expect(await words.final()).toBe("tolong cek server.");
    await until(() => rows.length === 1, "the cost written");
    expect(rows[0]!.seconds).toBe(0.12);
  });

  test("two turns whose final texts come in the wrong order are given in the order they were spoken", async () => {
    fake.mode = { reversed: true };
    serve();
    const p = await readyPage();
    p.ws.send(S1.slice(0, 1000)); commit(p);
    p.ws.send(S1.slice(0, 2000)); commit(p);
    await until(() => p.frames.filter((f) => f.type === "final").length === 2, "both final texts");
    expect(p.frames.filter((f) => f.type === "final")).toEqual([{ type: "final", text: "tolong.", bytes: 1000 }, { type: "final", text: "cek.", bytes: 2000 }]);
  });

  test("a minute of quiet or the longest time ends it, after the final text of what was said", async () => {
    for (const [limits, code] of [[{ idleMs: 60 }, "idle"], [{ maxMs: 150 }, "max"]] as const) {
      serve({ limits });
      const p = await readyPage();
      p.ws.send(S1.slice(0, 1920));
      expect((await ended(p)).code).toBe(code);
      expect(p.frames.filter((f) => f.type === "final")).toHaveLength(1);
      await until(() => fake.open() === 0, "OpenAI's line closed");
      dash.stop(true);
    }
  });

  test("a new session replaces the old one, whose cost is counted first", async () => {
    serve();
    const a = await readyPage();
    a.ws.send(S1);
    await until(() => fake.audio.length === 1, "audio at the provider");
    const b = await readyPage();
    expect(a.end()?.code).toBe("replaced");
    expect(rows).toHaveLength(1);
    expect(fake.open()).toBe(1);
    expect(b.end()).toBeUndefined();
  });
});

describe("who may open it", () => {
  const status = async (headers: Record<string, string>) =>
    (await fetch(`http://127.0.0.1:${port}${SPEECH_LIVE_PATH}`, { headers: { Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13", ...headers } })).status;

  test("another site, no Origin, another Host and a proxied visitor are refused before the upgrade", async () => {
    serve();
    const own = `http://127.0.0.1:${port}`;
    expect(await status({ Origin: "https://evil.example" })).toBe(403);
    expect(await status({ Origin: `http://127.0.0.1:${port + 1}` })).toBe(403);
    expect(await status({})).toBe(403);
    expect(await status({ Origin: own, Host: "evil.example" })).toBe(403);
    expect([401, 403]).toContain(await status({ Origin: own, "x-forwarded-for": "10.0.0.9" }));
    expect(fake.calls).toHaveLength(0);
  });

  test("an agent session and a read-only dashboard are refused", async () => {
    serve();
    const never = { upgrade: () => { throw new Error("upgraded"); } } as unknown as Parameters<typeof relay.upgrade>[1];
    const req = () => new Request(`http://127.0.0.1:${port}${SPEECH_LIVE_PATH}`, { headers: { origin: `http://127.0.0.1:${port}` } });
    const agent = req();
    markActor(agent, "manager:m1");
    expect(relay.upgrade(agent, never)?.status).toBe(409);
    expect(createLiveSocket({ token: null, readOnly: true }, port).upgrade(req(), never)?.status).toBe(403);
  });

  test("a wrong token, no hello, and wrong frames end it with nothing sent on", async () => {
    serve({ helloMs: 60 });
    expect((await ended(page("x".repeat(64)))).code).toBe("protocol");
    expect((await ended(page(null))).why).toBe("no hello came");
    for (const bad of [new Uint8Array(3), new Uint8Array(LIVE_FRAME_MAX + 2), "{", JSON.stringify({ type: "delete" }), "x".repeat(2_000)]) {
      const p = await readyPage();
      p.ws.send(bad);
      expect((await ended(p)).code).toBe("protocol");
      await until(p.closed, "the page's line closed");
    }
    expect(fake.audio).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });
});

test("the real dashboard serves it, off until the owner chooses it", async () => {
  serve(); // for a free port
  dash.stop(true);
  const before = sigintHandlers();
  const log = spyOn(console, "log").mockImplementation(() => {});
  const running = dashboardCommand.run(["--port", String(port), "--host", "127.0.0.1"]);
  try {
    let token = "";
    await until(() => { void fetch(`http://127.0.0.1:${port}/api/session`).then(async (r) => { token = ((await r.json()) as { token: string }).token; }, () => {}); return token !== ""; }, "the dashboard is up", 10_000);
    expect(await ended(page(token))).toEqual({ type: "end", code: "off", why: "live transcription by OpenAI is off" });
  } finally {
    stopAddedSigint(before);
    await running;
    log.mockRestore();
  }
}, 15_000);

describe("the monthly cap", () => {
  const spent = (usd: number, at = new Date().toISOString()): UsageRow => ({ at, id: "openai", role: "live", ok: true, seconds: 60, usd });

  test("reached: a new session is refused and OpenAI is not called", async () => {
    rows = [spent(4), spent(6)];
    serve();
    expect(await ended(page())).toEqual({ type: "end", code: "cap", why: "this month's limit for live voice ($10) is reached" });
    cfg = { speech: { live: "openai", monthlyCapUsd: 0 } } as unknown as Config;
    rows = [];
    expect((await ended(page())).code).toBe("cap");
    expect(fake.calls).toHaveLength(0);
  });

  test("reached while it runs: it ends there, and nothing over the cap is sent", async () => {
    cfg = { speech: { live: "openai", monthlyCapUsd: 3 * PER_S } } as unknown as Config;
    serve();
    const p = await readyPage();
    for (let i = 0; i < 6; i++) p.ws.send(S1);
    expect((await ended(p)).code).toBe("cap");
    await until(() => rows.length === 1, "the cost written");
    expect(fake.audio.length).toBeLessThanOrEqual(3);
    expect(rows[0]!.seconds).toBe(3);
    expect((await ended(page())).code).toBe("cap"); // and stays shut
  });

  test("the cost is written while it runs: a crash after 20 s loses only what came since the last write", async () => {
    serve({ limits: { flushMs: 40 } });
    const p = await readyPage();
    for (let i = 0; i < 20; i++) p.ws.send(S1);
    await until(() => rows.reduce((n, r) => n + r.seconds!, 0) === 20, "20 s written with the session still open");
    expect(fake.open()).toBe(1);
    const c = { speech: { monthlyCapUsd: 5 } } as unknown as Config;
    expect(speechView(c, () => null, rows).live).toMatchObject({ source: "browser", capUsd: 5, reached: false, seconds: 20 }); // what a new process reads
    p.ws.close();
    await until(() => fake.open() === 0, "closed");
    expect(rows.reduce((n, r) => n + r.usd!, 0)).toBeCloseTo(20 * PER_S, 10); // nothing counted twice
  });

  test("a cost that can't be written ends the session", async () => {
    writes = () => { throw new Error("disk full"); };
    serve({ limits: { flushMs: 40 } });
    const p = await readyPage();
    p.ws.send(S1);
    expect((await ended(p)).code).toBe("ledger");
  });

  test("live use counts in the month's spend, not as listening, ranking or health; last month's does not count", () => {
    const v = speechView({} as Config, () => "p", [spent(9.5, "2020-01-01T00:00:00.000Z"), spent(2)]);
    expect(v.live).toEqual({ source: "browser", chosen: "local", usedUsd: 2, capUsd: 10, reached: false, seconds: 60 });
    expect(v.monthUsd).toBe(2);
    expect(v.monthByRole!.listen).toEqual({ usd: 0, seconds: 0 });
    expect(v.last.listen).toBeNull();
    expect(v.providers.find((p) => p.id === "openai")!.health).toMatchObject({ calls7d: 0, lastOkAt: null, okRate7d: null });
  });
});

describe("the owner's own server (Custom)", () => {
  const OWN = "w".repeat(24); // test-only
  const own = (over: Partial<LiveDeps> = {}) => {
    cfg = { speech: { live: "server" }, voice: { baseUrl: fake.base }, ownerLanguage: "id" } as unknown as Config; // the saved address, as in the app
    serve({ base: undefined, key: async (id) => (id === "server" ? OWN : key), ...over });
  };
  beforeEach(() => { fake.models = ["gpt-5", "gpt-transcribe", "openai/gpt-live-transcribe"]; });

  test("its live model writes the words at the saved address with its own key, counted at OpenAI's price on the shared cap", async () => {
    own();
    const p = page();
    await until(() => p.frames.length > 0, "an answer to hello");
    expect(p.frames[0]).toEqual({ type: "ready", model: "openai/gpt-live-transcribe", by: "server" });
    p.ws.send(S1);
    commit(p);
    await until(() => p.frames.some((f) => f.type === "final"), "the final text");
    expect(fake.calls).toEqual([{ url: "/v1/realtime?intent=transcription", auth: `Bearer ${OWN}` }]);
    expect(fake.updates[0]).toMatchObject({ audio: { input: { transcription: { model: "openai/gpt-live-transcribe", languages: ["id"] } } } });
    p.ws.close();
    await until(() => rows.length === 1, "the cost written");
    expect(rows[0]).toMatchObject({ id: "server", role: "live", seconds: 1, model: "openai/gpt-live-transcribe", usd: expect.closeTo(PER_S, 10) });
    rows = [{ at: new Date().toISOString(), id: "openai", role: "live", ok: true, usd: 10 }]; // spent at OpenAI
    expect((await ended(page())).code).toBe("cap");
  });

  test("its key is looked for with the settings of now, so \"No key needed\" is known there", async () => {
    let asked: Config | null = null;
    own({ key: async (_, c) => { asked = c; return OWN; } });
    const p = page();
    await until(() => p.frames.length > 0, "an answer to hello");
    expect(asked as Config | null).toBe(cfg);
    p.ws.close();
  });

  test("a proxy that lists the model but doesn't pass the socket is said as that, not as a wrong key", async () => {
    const log = spyOn(console, "warn").mockImplementation(() => {});
    const why = "your server has openai/gpt-live-transcribe but doesn't pass live connections";
    for (const mode of [{ refuse: 404 }, { refuse: 400 }, { dead: "silent" }, { dead: "closes" }] as const) {
      fake.mode = mode;
      own({ limits: { readyMs: 80 } });
      expect((await ended(page())).why).toBe(why);
      dash.stop(true);
    }
    fake.mode = { refuse: 401 };
    own();
    const refused = await ended(page());
    expect(refused.why).toBe("your server refused the key for live connections");
    expect(JSON.stringify([refused, log.mock.calls])).not.toMatch(new RegExp(`${OWN}|127\\.0\\.0\\.1`));
    log.mockRestore();
    expect(rows).toHaveLength(0);
  });

  test("no live model, no key, an unusable address or a server that is gone: said plainly, and nothing goes to OpenAI instead", async () => {
    fake.models = ["gpt-transcribe", "tts-1"];
    own();
    expect(await ended(page())).toMatchObject({ code: "no-model", why: "your server lists no model for live words" });
    dash.stop(true);
    own({ key: async (id) => (id === "server" ? null : FAKE_KEY) });
    expect((await ended(page())).code).toBe("no-key");
    dash.stop(true);
    own({ config: async () => ({ speech: { live: "server" }, voice: { baseUrl: "http://not-local.example/v1" } }) as unknown as Config });
    expect((await ended(page())).why).toBe("your server's saved address can't be used");
    dash.stop(true);
    fake.models = ["gpt-live-transcribe"];
    resetModelCache();
    own();
    (await readyPage("server")).ws.close(); // the list is kept for a day
    fake.stop();
    expect((await ended(page())).why).toBe("your server could not be reached");
    expect(fake.calls).toHaveLength(1);
  });
});

describe("this computer chosen while a session at a service runs", () => {
  const OFF = { type: "end", code: "off", why: "this computer writes your words now" } as const;
  const HERE = { speech: { live: "openai", primary: { listen: "local" } }, ownerLanguage: "id" } as unknown as Config;
  let looks: number;
  const watched = (over: Partial<LiveDeps> = {}) => serve({ watchMs: 5, config: async () => { looks++; return cfg; }, ...over });
  beforeEach(() => { looks = 0; });
  /** Several looks' worth of time without one. */
  const noMoreLooks = async () => {
    await Bun.sleep(10); // a look already under way
    const seen = looks;
    await Bun.sleep(40);
    expect(looks).toBe(seen);
  };

  for (const by of ["openai", "server"] as const) {
    test(`a session to ${by} ends, its line closes, its cost is written and no later audio is sent`, async () => {
      fake.models = ["gpt-live-transcribe"];
      cfg = { speech: { live: by }, voice: { baseUrl: fake.base }, ownerLanguage: "id" } as unknown as Config;
      watched(by === "server" ? { base: undefined } : {});
      const p = await readyPage(by);
      p.ws.send(S1);
      await until(() => fake.audio.length === 1, "audio at the provider");
      cfg = { ...cfg, speech: HERE.speech } as Config;
      expect(await ended(p)).toEqual(OFF);
      p.ws.send(S1);
      await until(() => fake.open() === 0 && rows.length === 1, "the provider's line closed and the cost written");
      expect(rows[0]).toMatchObject({ id: by, seconds: 1 });
      await noMoreLooks();
      expect(fake.audio).toHaveLength(1);
    });
  }

  test("another new choice leaves the running session alone", async () => {
    watched();
    const p = await readyPage();
    cfg = { speech: { live: "browser" }, ownerLanguage: "id" } as unknown as Config;
    const seen = looks;
    await until(() => looks > seen + 2, "looks at the new choice");
    p.ws.send(S1);
    await until(() => fake.audio.length === 1, "audio still sent on");
    expect(p.end()).toBeUndefined();
    p.ws.close();
  });

  test("settings that can't be read change nothing, are logged once, and the next look decides", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    let broken = 0;
    watched({ config: async () => {
      if (++looks > 2 && broken < 2) { broken++; throw new Error("half written"); } // 1: the start, 2: the first look
      return broken === 2 ? HERE : cfg;
    } });
    const p = await readyPage();
    expect(await ended(p)).toEqual(OFF);
    expect(broken).toBe(2);
    expect(log.mock.calls).toEqual([["speech: the settings could not be read during a live session, looking again: half written"]]);
    log.mockRestore();
  });

  test("once the session is over, however it ended, nobody looks at the settings", async () => {
    watched();
    (await readyPage()).ws.close(); // the page leaves
    await until(() => fake.open() === 0, "closed");
    await noMoreLooks();

    const a = await readyPage(); // another tab takes over, and is refused itself
    cfg = { speech: { live: "browser" } } as unknown as Config;
    await ended(page());
    expect((await ended(a)).code).toBe("replaced");
    await noMoreLooks();

    cfg = { speech: { live: "openai" }, ownerLanguage: "id" } as unknown as Config;
    for (const [limits, mode, code] of [[{ idleMs: 40 }, {}, "idle"], [{ maxMs: 40 }, {}, "max"], [{}, { dropAt: 1 }, "provider"], [{}, {}, "protocol"]] as const) {
      dash.stop(true);
      fake.mode = mode;
      watched({ limits });
      const p = await readyPage();
      if (code === "provider") p.ws.send(S1);
      if (code === "protocol") p.ws.send("{"); // ended by the relay itself
      expect((await ended(p)).code).toBe(code);
      await noMoreLooks();
    }
  });

  test("a session of this computer reads the settings only at its start", async () => {
    cfg = HERE;
    watched({ files: { here: () => true } as unknown as LiveDeps["files"], engine: async () => ({ base: fake.base, key: "k" }) });
    const p = page();
    await until(() => p.frames.length > 0, "an answer to hello");
    expect(p.frames[0]).toMatchObject({ type: "ready", by: "local" });
    await Bun.sleep(40);
    expect(looks).toBe(1);
    p.ws.close();
  });

  test("chosen while the session was starting: it ends right after it opened, with no audio sent", async () => {
    watched({ config: async () => (++looks === 1 ? cfg : HERE) });
    expect(await ended(page())).toEqual(OFF);
    await until(() => fake.open() === 0, "closed");
    expect(fake.audio).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });
});

describe("every failure ends it with a plain reason", () => {
  const cases: [string, () => void, string, RegExp][] = [
    ["not switched on", () => { cfg = {} as Config; }, "off", /is off/],
    ["no key", () => { key = null; }, "no-key", /no OpenAI key/],
    ["no live model for the key", () => { fake.models = ["gpt-transcribe", "tts-1"]; }, "no-model", /no live model/],
    ["the key is refused", () => { fake.mode = { refuse: 401 }; }, "provider", /refused the key|did not accept/],
    ["the model is gone", () => { fake.mode = { error: "model_not_found" }; }, "provider", /no longer offers/],
    ["OpenAI never takes the session", () => { fake.mode = { mute: true }; }, "slow", /in time/],
  ];
  for (const [name, arrange, code, why] of cases) {
    test(name, async () => {
      arrange();
      serve({ limits: { readyMs: 80 } });
      const end = await ended(page());
      expect(end.code).toBe(code as never);
      expect(end.why).toMatch(why);
      expect(end.why).not.toContain(FAKE_KEY);
      expect(rows).toHaveLength(0);
    });
  }

  const during: [string, FakeProvider["mode"], string][] = [
    ["the line to OpenAI drops", { dropAt: 1 }, "provider"],
    ["OpenAI can't write the turn down", { failItem: true }, "provider"],
    ["the final text never comes", { noFinal: true }, "slow"],
    ["the final text comes too late", { finalAfterMs: 400 }, "slow"],
  ];
  for (const [name, mode, code] of during) {
    test(`${name}: ends, and what was sent is still counted`, async () => {
      fake.mode = mode;
      serve({ limits: { finalMs: 100 } });
      const p = await readyPage();
      p.ws.send(S1);
      commit(p);
      expect((await ended(p)).code).toBe(code as never);
      expect(p.frames.some((f) => f.type === "final")).toBe(false);
      await until(() => rows.length === 1, "the cost written");
      expect(rows[0]!.seconds).toBe(1);
    });
  }
});
