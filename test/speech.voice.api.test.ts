import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeSpeechVoiceModule } from "../src/server/speech.voice.api.ts";
import type { LocalSet } from "../src/speech/local/local.pins.ts";
import { createLocalFiles } from "../src/speech/local/local.ready.ts";
import { useTempHome } from "./test.home.ts";

// A voice print for the page. The disk, the download and the engine are made up.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const PATH = "/api/speech/voice";
const SOUND = Uint8Array.of(1, 2, 3);
const MADE = { print: [0.25, -0.5], seconds: 2 };

let db: Database;
let disk: Set<LocalSet>;
let fetched: LocalSet[];
let sent: [string, string | null, number][];
let lines: string[];
let engine: (init: RequestInit) => Promise<Response>;
let files: ReturnType<typeof createLocalFiles>;

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  db = openDb();
  disk = new Set(["voice"]);
  [fetched, sent, lines] = [[], [], []];
  engine = async () => Response.json(MADE);
  files = createLocalFiles({
    readyFiles: (set) => (disk.has(set) ? {} : null),
    ensureFiles: (set) => (fetched.push(set), new Promise(() => {})),
    fetchState: () => ({ state: "missing", done: 0, total: 1 }),
  });
});
afterEach(() => {
  db.close();
  process.env.CM_LOCAL_SPEECH = "off";
});

async function ask(o: { agent?: boolean; from?: string; body?: Uint8Array<ArrayBuffer>; signal?: AbortSignal } = {}) {
  const module = makeSpeechVoiceModule({
    files,
    engine: (url, init) => {
      sent.push([url, new Headers(init.headers).get("content-type"), (init.body as Uint8Array).length]);
      return engine(init);
    },
    log: (line) => lines.push(line),
  });
  const req = new Request(`http://127.0.0.1:${PORT}${PATH}`, {
    method: "POST", body: o.body ?? SOUND, signal: o.signal,
    headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "audio/webm", ...(o.from ? { "x-forwarded-for": o.from } : {}) },
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await module.write(req, db, PATH, { readOnly: false, token: SESSION }, PORT);
  return { status: res.status, json: await res.json(), used: req.bodyUsed };
}
const answer = async () => {
  const r = await ask();
  return [r.status, r.json];
};

test("the recording goes to the engine as it came, and its print comes back", async () => {
  expect(await answer()).toEqual([200, MADE]);
  expect(sent).toEqual([["http://127.0.0.1/claude-manager-speech/v1/voice", "audio/webm", 3]]);
});

test("too little speech or sound the engine can't use is no print, without a line", async () => {
  for (const res of [Response.json({ print: [], seconds: 0.1 }), new Response("", { status: 400 }), new Response("", { status: 415 })]) {
    engine = async () => res;
    expect(await answer()).toEqual([200, { print: null }]);
  }
  expect(lines).toEqual([]);
});

test("while the model is not here the answer is at once, and it is fetched once", async () => {
  disk.clear();
  expect(await answer()).toEqual([200, { print: null }]);
  expect(await answer()).toEqual([200, { print: null }]);
  expect([fetched, sent]).toEqual([["voice"], []]);
});

test("an engine that fails is one line without the sound or the numbers", async () => {
  engine = async () => Response.json({ error: { message: "x" } }, { status: 500 });
  expect(await answer()).toEqual([200, { print: null }]);
  engine = async () => new Response("[0.25, -0.5");
  expect(await answer()).toEqual([200, { print: null }]);
  engine = async () => { throw new Error("it would not start"); };
  expect(await answer()).toEqual([200, { print: null }]);
  expect(lines).toEqual(["the engine answered HTTP 500", "the engine's answer could not be read", "it would not start"].map((why) => `speech: a voice was not compared: ${why}`));
});

test("a caller who hangs up is passed on to the engine and is no fault", async () => {
  const gone = new AbortController();
  engine = (init) => new Promise((_, no) => {
    init.signal!.addEventListener("abort", () => no(init.signal!.reason));
    gone.abort();
  });
  expect((await ask({ signal: gone.signal })).json).toEqual({ print: null });
  expect(lines).toEqual([]);
});

test("an agent and another machine are refused with the body unread, and local speech turned off does nothing", async () => {
  expect(await ask({ agent: true })).toMatchObject({ status: 409, used: false });
  expect(await ask({ from: "10.0.0.9" })).toMatchObject({ status: 403, used: false });
  process.env.CM_LOCAL_SPEECH = "off";
  disk.clear();
  expect(await answer()).toEqual([200, { print: null }]);
  expect([sent, fetched]).toEqual([[], []]);
});
