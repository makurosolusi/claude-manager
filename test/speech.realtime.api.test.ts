import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { makeSpeechRealtimeModule, type SpeechRealtimeDeps } from "../src/server/speech.realtime.api.ts";
import { READ_MAX_CHARS, TRIAL_SENTENCES, type TrialLine } from "../src/speech/speech.reader.trial.ts";
import { resetModelCache } from "../src/speech/speech.models.fetch.ts";
import { REALTIME_MODEL } from "../src/speech/speech.openai.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { until } from "./speech.live.fake.ts";
import { type FakeReader, fakeReader, READER_KEY, USAGE_USD } from "./speech.reader.fake.ts";
import { useTempHome } from "./test.home.ts";

// The trial of OpenAI's realtime voice (T-962): one sentence and the check of 20, against a local fake. Nothing leaves this machine.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const ONE = "/api/speech/try/realtime";
const CHECK = "/api/speech/try/realtime/check";

let db: Database;
let fake: FakeReader;
let rows: UsageRow[];
let key: string | null;
let clock: number;
let cfg: Config;
let mod: ReturnType<typeof makeSpeechRealtimeModule>;
const make = (over: Partial<SpeechRealtimeDeps> = {}) => {
  mod = makeSpeechRealtimeModule({ config: async () => cfg, key: async () => key, rows: async () => rows, usage: async (r) => void rows.push(r), base: fake.base, now: () => clock, ...over });
};
beforeEach(() => {
  db = openDb(); fake = fakeReader(); rows = []; key = READER_KEY; clock = Date.now(); cfg = {} as Config;
  make();
});
afterEach(() => { fake.stop(); db.close(); });

interface SendOpts { agent?: boolean; headers?: Record<string, string>; signal?: AbortSignal; method?: string }
function send(path: string, body: BodyInit | object, o: SendOpts = {}): Promise<Response> {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method: o.method ?? "POST", headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers },
    body: body instanceof ReadableStream ? body : JSON.stringify(body), signal: o.signal,
  });
  if (o.agent) markActor(req, "manager:abc");
  return mod.write(req, db, path, { readOnly: false, token: SESSION }, PORT);
}
const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as any });
const lines = async (res: Response): Promise<TrialLine[]> => (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as TrialLine);
const TEXT = "Tugas itu belum selesai.";
const spentAll = (): UsageRow => ({ at: new Date(clock).toISOString(), id: "openai", role: "live", ok: true, usd: 10 });

describe("who may call", () => {
  test("an agent gets 409, another machine 403, before any body is read; a page without the token 403; nothing is asked of OpenAI", async () => {
    for (const path of [ONE, CHECK]) {
      for (const [status, o] of [[409, { agent: true }], [403, { headers: { "x-forwarded-for": "10.0.0.9" } }]] as const) {
        let pulled = false;
        const body = new ReadableStream({ pull(c) { pulled = true; c.enqueue(new Uint8Array([1])); c.close(); } }, { highWaterMark: 0 });
        expect((await send(path, body, o)).status).toBe(status);
        expect(pulled).toBe(false);
      }
      expect((await send(path, { voice: "marin", text: TEXT }, { headers: { "x-cm-token": "x" } })).status).toBe(403);
    }
    expect(fake.calls).toEqual([]);
  });
  test("the dashboard serves both routes, writes only", () => {
    for (const path of [ONE, CHECK]) {
      const m = API_MODULES.find((x) => x.matches(path))!;
      expect([m.isWrite("POST", path), m.isWrite("PUT", path)]).toEqual([true, false]);
    }
  });
});

describe("the owner's own server (Custom)", () => {
  const OWN = "w".repeat(24); // test-only
  const body = { voice: "marin", text: TEXT, provider: "server" };
  beforeEach(() => {
    resetModelCache();
    cfg = { voice: { baseUrl: fake.base } } as unknown as Config; // the saved address, as in the app
    make({ base: undefined, key: async (id) => (id === "server" ? OWN : null) });
  });

  test("reads with the realtime model it lists, at its address with its key, counted at OpenAI's price", async () => {
    fake.models = ["gpt-5", "openai/gpt-realtime-2.1"];
    const r = await json(await send(ONE, body));
    expect(r.body).toMatchObject({ same: true, transcript: TEXT });
    expect(fake.calls).toEqual([{ url: "/v1/realtime?model=openai%2Fgpt-realtime-2.1", auth: `Bearer ${OWN}` }]);
    expect(rows).toEqual([expect.objectContaining({ id: "server", role: "live", try: true, model: "openai/gpt-realtime-2.1", usd: r.body.usd })]);
    expect(r.body.usd).toBeCloseTo((100 * 32 + 70 * 64) / 1e6, 10); // the full model's audio price for every token: never too little
    const before = r.body.usd;
    clock += 5_000;
    resetModelCache();
    fake.models = ["gpt-realtime-2.1", "gpt-realtime-2.1-mini"]; // the cheaper one is preferred
    expect((await json(await send(ONE, body))).body.usd).toBeLessThan(before);
  });

  test("its key is looked for with the settings of now, so \"No key needed\" is known there", async () => {
    let asked: Config | null = null;
    make({ base: undefined, key: async (_, c) => { asked = c; return null; } });
    await send(ONE, body);
    expect(asked as Config | null).toBe(cfg);
  });

  test("a proxy that doesn't pass sockets, one without a model for it, and no key: each in its own words, never the key", async () => {
    fake.models = ["gpt-realtime-2.1"];
    fake.mode = { refuse: 404 };
    const r = await json(await send(ONE, body));
    expect(r).toEqual({ status: 422, body: { error: "Your server has gpt-realtime-2.1 but doesn't pass live connections.", code: "provider" } });
    clock += 5_000;
    expect((await lines(await send(CHECK, body))).at(-1)).toEqual({ type: "end", why: "Your server has gpt-realtime-2.1 but doesn't pass live connections." });
    clock += 5_000;
    resetModelCache();
    fake.models = ["gpt-5"];
    expect((await json(await send(ONE, body))).body).toEqual({ error: "Your server lists no realtime model that can be tried here.", code: "no-model" });
    make({ base: undefined, key: async () => null });
    expect((await json(await send(ONE, body))).body.code).toBe("no-key");
    expect((await send(ONE, { ...body, provider: "openrouter" })).status).toBe(400);
    expect(JSON.stringify(r)).not.toContain(OWN);
    expect(rows).toEqual([]);
  });
});

describe("one sentence", () => {
  test("gives the sound, the transcript, whether every word matched, the time and the cost, on a row marked try", async () => {
    const r = await json(await send(ONE, { voice: "cedar", text: `  ${TEXT} ` }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ text: TEXT, transcript: TEXT, same: true, fault: null, ms: expect.any(Number), usd: expect.closeTo(USAGE_USD, 12) });
    expect(Buffer.from(r.body.audio, "base64").subarray(0, 4).toString()).toBe("RIFF");
    expect(fake.sent[0]!.session).toMatchObject({ audio: { output: { voice: "cedar" } } });
    expect(rows).toEqual([expect.objectContaining({ role: "live", ok: true, try: true, model: REALTIME_MODEL, chars: TEXT.length, usd: r.body.usd })]);
    await until(() => fake.open() === 0, "the line closed");
  });
  test("different words come back marked", async () => {
    fake.say = (t) => t.replace("belum", "sudah");
    expect((await json(await send(ONE, { voice: "marin", text: TEXT }))).body).toMatchObject({ same: false, fault: "words", transcript: "Tugas itu sudah selesai." });
  });
  test("bad input is refused before anything is sent", async () => {
    for (const body of [{ voice: "nova", text: TEXT }, { text: TEXT }, { voice: "marin", text: " " }, { voice: "marin", text: "x".repeat(READ_MAX_CHARS + 1) }, [1]]) {
      expect((await send(ONE, body)).status).toBe(400);
    }
    expect(fake.calls).toEqual([]);
  });
  test("no key, no usable address, the cap and a refused key say so; the key is in no answer", async () => {
    key = null;
    expect(await json(await send(ONE, { voice: "marin", text: TEXT }))).toEqual({ status: 422, body: { error: "OpenAI has no key yet. Add one in Settings › Voice, step 1.", code: "no-key" } });
    key = READER_KEY;
    rows = [spentAll()];
    for (const path of [ONE, CHECK]) {
      clock += 5_000;
      expect(await json(await send(path, { voice: "marin", text: TEXT }))).toEqual({ status: 422, body: { error: "Not started: this month's limit for live voice ($10) is reached.", code: "cap" } });
    }
    expect(fake.calls).toEqual([]);
    rows = [];
    clock += 5_000;
    fake.mode = { sessionError: "invalid_api_key" };
    const r = await json(await send(ONE, { voice: "marin", text: TEXT }));
    expect(r).toEqual({ status: 422, body: { error: "OpenAI refused the key.", code: "provider" } });
    clock += 5_000;
    make({ base: undefined });
    cfg = { speech: { baseUrls: { openai: "http://not-local.example" } } } as unknown as Config;
    expect((await json(await send(ONE, { voice: "marin", text: TEXT }))).body.code).toBe("no-address");
  });
  test("one at a time, and a second apart", async () => {
    const first = send(ONE, { voice: "marin", text: TEXT });
    expect(await json(await send(CHECK, { voice: "marin" }))).toEqual({ status: 429, body: { error: "One try at a time." } });
    expect((await first).status).toBe(200);
    expect((await send(ONE, { voice: "marin", text: TEXT })).status).toBe(429);
    clock += 1_000;
    expect((await send(ONE, { voice: "marin", text: TEXT })).status).toBe(200);
  });
});

describe("the check of 20", () => {
  test("reads the fixed sentences one after another on one line, one result each, and pays for each", async () => {
    fake.say = (t) => t.replace("belum", "sudah");
    const got = await lines(await send(CHECK, { voice: "marin" }));
    expect(got.at(-1)).toEqual({ type: "end", why: null });
    const reads = got.flatMap((l) => (l.type === "read" ? [l.read] : []));
    expect(reads.map((r) => r.text)).toEqual(TRIAL_SENTENCES.map((s) => s.text));
    expect(reads.filter((r) => !r.same).map((r) => r.text)).toEqual(TRIAL_SENTENCES.filter((s) => s.text.includes("belum")).map((s) => s.text));
    expect(JSON.stringify(got)).not.toContain("audio");
    expect([fake.calls.length, rows.length, rows.every((r) => r.try)]).toEqual([1, 20, true]);
    clock += 1_000;
    expect((await send(ONE, { voice: "marin", text: TEXT })).status).toBe(200); // the turn was given back
  });

  test("stopping cancels the sentence being read, writes its cost and frees the turn", async () => {
    fake.mode = { after: "hang" };
    const res = await send(CHECK, { voice: "marin" });
    const reader = res.body!.getReader();
    const next = reader.read();
    await until(() => fake.sent.length === 2, "the first sentence asked for");
    await Bun.sleep(20);
    await reader.cancel();
    await next;
    await until(() => rows.length === 1 && fake.open() === 0, "paid and closed");
    expect(fake.sent.map((e) => e.type)).toEqual(["session.update", "response.create", "response.cancel"]);
    fake.mode = {};
    clock += 1_000;
    expect((await send(ONE, { voice: "marin", text: TEXT })).status).toBe(200);
  });

  test("over a real connection: results come while it runs, and closing the page stops the paid run", async () => {
    let port = 0;
    const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => mod.write(req, db, new URL(req.url).pathname, { readOnly: false, token: SESSION }, port) });
    port = srv.port!;
    try {
      const said = fake.say;
      fake.say = (t) => { fake.mode = { after: "hang" }; return said(t); }; // the second sentence never ends by itself
      const ctrl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}${CHECK}`, { method: "POST", signal: ctrl.signal, body: JSON.stringify({ voice: "marin" }),
        headers: { origin: `http://127.0.0.1:${port}`, "x-cm-token": SESSION, "content-type": "application/json" } });
      const first = await res.body!.getReader().read();
      expect(new TextDecoder().decode(first.value)).toContain('"type":"read"');
      await until(() => fake.sent.length === 3, "the second sentence asked for");
      ctrl.abort();
      await until(() => rows.length === 2 && fake.open() === 0, "cancelled, paid and closed");
      expect(fake.sent.at(-1)).toEqual({ type: "response.cancel", response_id: "resp_2" });
    } finally {
      srv.stop(true);
    }
  });

  test("the cap in the middle ends the run with its reason; a slow sentence is a miss and the run goes on", async () => {
    cfg = { speech: { monthlyCapUsd: 3 * USAGE_USD } } as unknown as Config;
    const got = await lines(await send(CHECK, { voice: "marin" }));
    expect(got).toHaveLength(4);
    expect(got.at(-1)).toMatchObject({ type: "end", why: expect.stringContaining("This month's limit for live voice") });
    cfg = {} as Config;
    rows = [];
    clock += 1_000;
    make({ limits: { readMs: 30, settleMs: 30 } });
    fake.mode = { after: "hang" };
    const slow = (await lines(await send(CHECK, { voice: "marin" }))).filter((l) => l.type === "read");
    expect(slow).toHaveLength(20);
    expect(slow[0]).toMatchObject({ read: { same: false, fault: "slow", transcript: "", usd: expect.closeTo(USAGE_USD, 12) } });
  });
});
