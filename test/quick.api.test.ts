import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { CHILD_SYSTEM, hasRoom, makeQuickModule, quickName, quickSettled, stopQuick } from "../src/server/quick.api.ts";
import { AT_ONCE_SYSTEM } from "../src/voice/at.once.words.ts";
import type { QuickCall } from "../src/voice/quick.types.ts";
import { QUICK_SYSTEM } from "../src/voice/quick.words.ts";
import { useTempHome } from "./test.home.ts";

// Who may ask for a quick answer, and with what. The logic behind it is made up: no Claude, no Mac.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const PATH = "/api/quick";
const HINT = { do: "hint", managerId: "m-1", page: "p1", turn: 1, text: "buka Safari" };

let db: Database;
let calls: QuickCall[];
let made: number;
let fails: Error | null;
beforeEach(() => {
  db = openDb();
  [calls, made, fails] = [[], 0, null];
});
afterEach(() => db.close());

const module = makeQuickModule(() => {
  made++;
  return {
    async handle(call) {
      calls.push(call);
      if (fails) throw fails;
      return { kind: "pass", mac: "Studio" };
    },
    open: () => false,
    stop: async () => {},
  };
});

async function post(body: unknown, o: { agent?: boolean; from?: string; token?: string; method?: string } = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${PATH}`, {
    method: o.method ?? "POST", body: JSON.stringify(body),
    headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": o.token ?? SESSION, "content-type": "application/json", ...(o.from ? { "x-forwarded-for": o.from } : {}) },
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await module.write(req, db, PATH, { readOnly: false, token: SESSION }, PORT);
  return { status: res.status, body: (await res.json()) as { error?: string; kind?: string } };
}

test("a call goes through as it is, trimmed, and gets the answer", async () => {
  expect(await post({ ...HINT, text: " buka Safari ", extra: 1 })).toEqual({ status: 200, body: { kind: "pass", mac: "Studio" } as never });
  expect((await post({ do: "start", managerId: "m-1", page: "p1", turn: 0 })).status).toBe(200);
  expect((await post({ ...HINT, text: "x".repeat(2_000) })).status).toBe(200);
  expect(calls.slice(0, 2)).toEqual([HINT as QuickCall, { do: "start", managerId: "m-1", page: "p1", turn: 0 }]);
});

test("otherMs goes through when it is a time; any other value is left out, never refused", async () => {
  calls = [];
  for (const otherMs of [2_600, 0, "x", -1, null, {}]) expect((await post({ ...HINT, otherMs })).status).toBe(200);
  expect(calls.map((c) => c.otherMs)).toEqual([2_600, 0, undefined, undefined, undefined, undefined]);
});

test("typed, on and off go through; a program's name goes trimmed, and one no program can have is left out", async () => {
  for (const more of [{ typed: true, app: " Notes " }, { typed: "yes", app: "a/b" }, { typed: false, app: "a".repeat(101) }, { app: 5 }]) expect((await post({ ...HINT, ...more })).status).toBe(200);
  expect(calls).toEqual([{ ...HINT, typed: true, app: "Notes" }, HINT, HINT, HINT] as QuickCall[]);
  for (const what of ["on", "off"]) expect((await post({ do: what, managerId: "m-1", page: "p1", turn: 0 })).status).toBe(200);
});

test("mode 12: GET tells the mode; a manager that is not there has none, an empty or very long id is a 400", async () => {
  const mode = { managerId: "m-1", app: "Notes", mac: "Studio" };
  const own = makeQuickModule(undefined, undefined, { of: (id) => (id === "m-1" ? mode : null) });
  expect((await get(own, "?manager=m-1")).body).toEqual({ orders: [], open: false, mode });
  expect(await get(own, "?manager=nobody")).toEqual({ status: 200, body: { orders: [], open: false, mode: null } });
  for (const id of ["", "m".repeat(101), "m".repeat(5_000)]) expect((await get(own, `?manager=${id}`)).status).toBe(400);
});

test("7: an agent, another machine, a wrong token and another method are refused, and nothing is asked", async () => {
  const before = made;
  expect((await post(HINT, { agent: true })).status).toBe(409);
  expect((await post(HINT, { from: "10.0.0.9" })).status).toBe(403);
  expect((await post(HINT, { token: "x".repeat(64) })).status).toBe(403);
  expect((await post(HINT, { method: "PUT" })).status).toBe(405);
  expect([calls, made]).toEqual([[], before]);
});

test("7: what is missing or wrong in a call is a 400 that names it", async () => {
  const wrong: [string, unknown][] = [
    ["managerId", { ...HINT, managerId: undefined }], ["managerId", { ...HINT, managerId: "../x" }],
    ["page", { ...HINT, page: "" }], ["do", { ...HINT, do: "jump" }], ["do", {}],
    ["turn", { ...HINT, turn: "1" }], ["turn", { ...HINT, turn: -1 }],
    ["text", { ...HINT, text: "x".repeat(2_001) }], ["text", { ...HINT, text: 5 }], ["text", { ...HINT, text: "  " }], ["body", [HINT]],
  ];
  for (const [names, body] of wrong) {
    const got = await post(body);
    expect([body, got.status, got.body.error?.split(/\W/)[0]]).toEqual([body, 400, names]);
  }
  expect(calls).toEqual([]);
});

test("stop before any call makes nothing; after a call it stops what was made", async () => {
  await stopQuick();
  let [built, stopped] = [0, 0];
  const own = makeQuickModule(() => (built++, { handle: async () => ({ kind: "pass", mac: "Studio" }), open: () => false, stop: async () => void stopped++ }));
  await own.stop();
  expect([built, stopped]).toEqual([0, 0]);
  const req = new Request(`http://127.0.0.1:${PORT}${PATH}`, {
    method: "POST", body: JSON.stringify(HINT),
    headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" },
  });
  expect((await own.write(req, db, PATH, { readOnly: false, token: SESSION }, PORT)).status).toBe(200);
  await own.stop();
  expect([built, stopped]).toEqual([1, 1]);
});

test("ready goes through", async () => {
  expect((await post({ do: "ready", managerId: "m-1", page: "p1", turn: 0 })).status).toBe(200);
  expect(calls).toEqual([{ do: "ready", managerId: "m-1", page: "p1", turn: 0 }]);
});

test("name makes the turns and asks them, settled only asks those that are there; after the end nothing is made", async () => {
  let built = 0;
  const make = () => (built++, {
    handle: async () => ({ kind: "pass" as const, mac: "Studio" }), open: () => false, stop: async () => {},
    name: async (...of: unknown[]) => JSON.stringify(of), settled: async (id: string, text: string) => id === "m-1" && text === "x",
  });
  const own = makeQuickModule(make);
  expect([await own.settled("m-1", "x"), built]).toEqual([false, 0]);
  expect(await own.name("m-1", "P", 2_500)).toBe('["m-1","P",2500]');
  expect([await own.settled("m-1", "x"), await own.settled("m-2", "x"), built]).toEqual([true, false, 1]);
  await own.stop();
  expect(await own.name("m-1", "P", 2_500)).toBeNull();
  const never = makeQuickModule(make);
  await never.stop();
  expect([await never.name("m-1", "P", 2_500), built]).toEqual([null, 1]);
});

test("the exports stand on the dashboard's own module: after its end a name is null, and nothing was settled", async () => {
  await stopQuick();
  expect([await quickName("m-1", "P", 10), await quickSettled("m-1", "x")]).toEqual([null, false]);
});

test("room: 700 MB and no critical pressure; what can't be read counts as room", () => {
  const mb = (n: number) => () => n * 1024 ** 2, fails = () => { throw new Error("no vm_stat"); };
  const saved = console.error;
  console.error = () => {};
  try {
    expect([hasRoom(mb(700), () => "normal"), hasRoom(mb(699), () => "normal"), hasRoom(mb(4_000), () => "critical"), hasRoom(mb(4_000), () => "unknown"), hasRoom(fails)]).toEqual([true, false, false, true, true]);
  } finally {
    console.error = saved;
  }
});

test("the child knows both jobs, the spoken one first and unchanged", () => {
  expect(CHILD_SYSTEM).toBe(`${QUICK_SYSTEM}\n\n${AT_ONCE_SYSTEM}`);
});

const ORDER = { page: "p1", turn: 1, at: "2026-01-02T03:04:05.000Z", words: "buka Safari", mac: "Studio", end: "done" as const, did: ['app "Safari"'], unsure: [] };

async function get(m: ReturnType<typeof makeQuickModule>, query: string, o: { agent?: boolean; from?: string; token?: string } = {}) {
  const url = new URL(`http://127.0.0.1:${PORT}${PATH}${query}`);
  const req = new Request(url, { headers: { "x-cm-token": o.token ?? SESSION, ...(o.from ? { "x-forwarded-for": o.from } : {}) } });
  if (o.agent) markActor(req, "manager:abc");
  const res = (await m.read(db, url, req, { readOnly: false, token: SESSION }, PORT))!;
  return { status: res.status, body: (await res.json()) as { orders?: unknown[]; open?: boolean; mode?: unknown } };
}

test("11: GET lists a chat's orders for the owner without making the turns, and shares the store with them", async () => {
  let built = 0;
  let shared: unknown;
  const own = makeQuickModule((past) => (built++, (shared = past), { handle: async () => ({ kind: "pass", mac: "Studio" }), open: (id) => id === "m-1", stop: async () => {} }));
  expect(await get(own, "?manager=m-1")).toEqual({ status: 200, body: { orders: [], open: false, mode: null } });
  expect(built).toBe(0);
  const req = new Request(`http://127.0.0.1:${PORT}${PATH}`, {
    method: "POST", body: JSON.stringify(HINT),
    headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" },
  });
  await own.write(req, db, PATH, { readOnly: false, token: SESSION }, PORT);
  (shared as { keep(id: string, item: typeof ORDER): void }).keep("m-1", ORDER);
  expect(await get(own, "?manager=m-1")).toEqual({ status: 200, body: { orders: [ORDER], open: true, mode: null } });
  expect((await get(own, "?manager=other")).body).toEqual({ orders: [], open: false, mode: null });
});

test("11: GET without a good manager id is a 400; an agent, another machine and a wrong token are refused", async () => {
  for (const query of ["", "?manager=", "?manager=..%2Fx"]) expect((await get(module, query)).status).toBe(400);
  expect((await get(module, "?manager=m-1", { agent: true })).status).toBe(409);
  expect((await get(module, "?manager=m-1", { from: "10.0.0.9" })).status).toBe(403);
  expect((await get(module, "?manager=m-1", { token: "x".repeat(64) })).status).toBe(403);
});

test("the module answers its own path only, and a failure is an error answer", async () => {
  expect([module.matches(PATH), module.matches(`${PATH}/x`), module.isWrite("POST", PATH), module.isWrite("GET", PATH)]).toEqual([true, false, true, false]);
  fails = new Error("broken");
  expect((await post(HINT)).status).toBeGreaterThanOrEqual(400);
});
