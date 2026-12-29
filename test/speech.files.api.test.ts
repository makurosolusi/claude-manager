import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeSpeechModule } from "../src/server/speech.api.ts";
import { makeSpeechModelsModule } from "../src/server/speech.models.api.ts";
import { createLocalFiles } from "../src/speech/local/local.ready.ts";
import type { LocalSet } from "../src/speech/local/local.pins.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { useTempHome } from "./test.home.ts";

// "Get it now" and "Use this computer": both fetch the files of this computer. The disk and the download are made up.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;

let db: Database;
let cfg: Config;
let asked: LocalSet[];
/** Ends the downloads on their way: undefined = done, a text = failed. */
let end: (why?: string) => Promise<void>;
let deps: Parameters<typeof makeSpeechModule>[0];

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  db = openDb();
  cfg = { ownerLanguage: "Indonesian" } as unknown as Config;
  asked = [];
  const waiting: [() => void, (e: Error) => void, LocalSet][] = [];
  const disk = new Set<LocalSet>();
  const failed = new Map<LocalSet, string>();
  end = async (why) => {
    for (const [ok, no, set] of waiting.splice(0)) why ? (failed.set(set, why), no(new Error(why))) : (disk.add(set), ok());
    await Bun.sleep(1);
  };
  const files = createLocalFiles({
    readyFiles: (set) => (disk.has(set) ? {} : null),
    ensureFiles: (set) => (asked.push(set), new Promise<void>((ok, no) => void waiting.push([ok, no, set]))),
    fetchState: (set) => (disk.has(set) ? { state: "ready", done: 34, total: 34 } : failed.has(set) ? { state: "failed", done: 0, total: 34, why: failed.get(set)! } : { state: "missing", done: 0, total: 34 }),
  });
  deps = {
    builtIn: null, vault: { read: async () => null, put: async () => undefined, remove: async () => false }, config: async () => cfg, write: async () => undefined,
    rows: async () => [], usage: async () => undefined, health: new SpeechHealth(), files,
  };
});
afterEach(() => {
  db.close();
  process.env.CM_LOCAL_SPEECH = "off";
});

async function send(method: string, path: string, body: unknown, o: { agent?: boolean; from?: string } = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, body: JSON.stringify(body), headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...(o.from ? { "x-forwarded-for": o.from } : {}) },
  });
  if (o.agent) markActor(req, "manager:abc");
  const mod = path.endsWith("/choice") ? makeSpeechModelsModule(deps) : makeSpeechModule(deps);
  expect(mod.isWrite!(method, path)).toBe(true);
  const res = await mod.write(req, db, path, { readOnly: false, token: SESSION }, PORT);
  const answer = (await res.json()) as any;
  return { status: res.status, answer, here: answer.providers?.find((p: { id: string }) => p.id === "local") };
}
const get = (role: unknown, o?: Parameters<typeof send>[3]) => send("POST", "/api/speech/files", { role }, o);

test("a press fetches one role's files at once, and the first answer says so", async () => {
  const r = await get("listen");
  expect([r.status, asked]).toEqual([200, ["listen"]]);
  expect(r.here.files).toMatchObject({ listen: { state: "fetching" }, speak: { state: "missing" } });
  await get("listen");
  expect(asked).toEqual(["listen"]); // pressed twice: one fetch
  await end();
  expect((await get("listen")).here.files.listen.state).toBe("ready");
  expect(asked).toEqual(["listen"]);
});

test("a press after a failure asks again at once, and the old reason is gone", async () => {
  await get("speak");
  await end("less than 1 GB is free");
  const again = await get("speak");
  expect(asked).toEqual(["speak", "speak"]);
  expect(again.here.files.speak).toEqual({ state: "fetching", done: 0, total: 34 });
});

test("the owner's own language decides which listening files; one it can't hear fetches none and claims none", async () => {
  cfg = { ownerLanguage: "English" } as unknown as Config;
  await get("listen");
  expect(asked).toEqual(["listen-en"]);
  cfg = { ownerLanguage: "Japanese" } as unknown as Config;
  const ja = await get("listen");
  expect(asked).toEqual(["listen-en"]);
  expect(ja.here).toMatchObject({ can: ["speak"], listen: null });
  expect(ja.answer).toMatchObject({ listenReady: false, speakReady: true });
});

test("an agent, another machine, an unknown role: refused, nothing fetched", async () => {
  expect((await get("listen", { agent: true })).status).toBe(409);
  expect((await get("listen", { from: "10.0.0.9" })).status).toBe(403);
  for (const role of ["live", "", null, 3]) expect((await get(role)).status).toBe(400);
  expect(asked).toEqual([]);
});

test("where this computer can't do it, a press fetches nothing", async () => {
  process.env.CM_LOCAL_SPEECH = "off";
  const r = await get("listen");
  expect([r.status, r.here, asked]).toEqual([200, undefined, []]);
});

test("making this computer first fetches that role; any other choice doesn't", async () => {
  await send("PUT", "/api/speech/choice", { role: "speak", primary: "openai" });
  await send("PUT", "/api/speech/choice", { role: "speak", primary: null });
  await send("PUT", "/api/speech/choice", { role: "speak", id: "local", voice: "F2" });
  expect(asked).toEqual([]);
  const r = await send("PUT", "/api/speech/choice", { role: "speak", primary: "local" });
  expect([r.status, asked, r.here.files.speak.state]).toEqual([200, ["speak"], "fetching"]);
});
