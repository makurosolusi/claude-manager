import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeSpeechWarmModule } from "../src/server/speech.warm.api.ts";
import type { LocalSet } from "../src/speech/local/local.pins.ts";
import { createLocalFiles, notHereYet } from "../src/speech/local/local.ready.ts";
import { machineLang } from "../src/speech/speech.machine.lang.ts";
import { useTempHome } from "./test.home.ts";

// What the mic asks for the moment it is pressed. The disk, the download and the engine are made up.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const PATH = "/api/speech/warm";

let db: Database;
let owner: string | undefined;
let disk: Set<LocalSet>;
let fetched: LocalSet[];
let warmed: string[];
let lines: string[];
let engine: () => Promise<void>;
let files: ReturnType<typeof createLocalFiles>;

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  db = openDb();
  owner = "Indonesian";
  disk = new Set(["listen"]);
  [fetched, warmed, lines] = [[], [], []];
  engine = async () => {};
  files = createLocalFiles({
    readyFiles: (set) => (disk.has(set) ? {} : null),
    ensureFiles: (set) => (fetched.push(set), new Promise(() => {})),
    fetchState: () => ({ state: "missing", done: 12_000_000, total: 34_000_000 }),
  });
});
afterEach(() => {
  db.close();
  process.env.CM_LOCAL_SPEECH = "off";
});

async function press(o: { agent?: boolean; from?: string; token?: string; method?: string } = {}) {
  const module = makeSpeechWarmModule({ config: async () => ({ ownerLanguage: owner }) as unknown as Config, files, warm: (lang) => (warmed.push(lang), engine()), log: (line) => lines.push(line) });
  const req = new Request(`http://127.0.0.1:${PORT}${PATH}`, {
    method: o.method ?? "POST", body: "{}",
    headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": o.token ?? SESSION, "content-type": "application/json", ...(o.from ? { "x-forwarded-for": o.from } : {}) },
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await module.write(req, db, PATH, { readOnly: false, token: SESSION }, PORT);
  return [res.status, ((await res.json()) as { state?: string }).state];
}

test("a press warms the engine in the owner's language and answers before it is up", async () => {
  engine = () => new Promise(() => {}); // it never gets there
  expect(await press()).toEqual([200, "warming"]);
  owner = undefined;
  disk.add("listen-en"); // whichever language this machine is set to, its files are there
  expect(await press()).toEqual([200, "warming"]);
  owner = "English";
  expect(await press()).toEqual([200, "warming"]);
  expect([warmed, fetched, lines]).toEqual([["id", machineLang(), "en"], [], []]);
});

test("an engine that fails is a line in the log, never an answer the page must show", async () => {
  engine = async () => { throw new Error("it would not start"); };
  expect(await press()).toEqual([200, "warming"]);
  await Bun.sleep(1);
  expect(lines).toEqual(["speech: this computer was not made ready to listen: it would not start"]);
});

test("files that are missing are fetched in the background, once; no engine is started for them", async () => {
  disk.clear();
  expect(await press()).toEqual([200, "fetching"]);
  expect(await press()).toEqual([200, "fetching"]);
  expect([fetched, warmed]).toEqual([["listen"], []]);
  expect(notHereYet("listen", files.state("listen", "id"))).toBe("This computer is fetching its listening files: 12 of 34 MB done. Try again in a moment.");
});

test("a language this computer can't hear, or local speech turned off: nothing is started", async () => {
  owner = "Japanese";
  expect(await press()).toEqual([200, "off"]);
  owner = "Indonesian";
  process.env.CM_LOCAL_SPEECH = "off";
  disk.clear();
  expect(await press()).toEqual([200, "off"]);
  expect([warmed, fetched]).toEqual([[], []]);
});

test("an agent, another machine, a wrong token and another method are refused, and nothing is started", async () => {
  expect((await press({ agent: true }))[0]).toBe(409);
  expect((await press({ from: "10.0.0.9" }))[0]).toBe(403);
  expect((await press({ token: "x".repeat(64) }))[0]).toBe(403);
  expect((await press({ method: "PUT" }))[0]).toBe(405);
  expect([warmed, fetched]).toEqual([[], []]);
});
