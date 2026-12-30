import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { API_MODULES, isWriteRoute } from "../src/server/api.routes.ts";
import { startKeys, type KeysProc } from "../src/server/keys.child.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const PATH = "/api/shortcuts/outside";

const get = async () => {
  const module = API_MODULES.find((m) => m.matches(PATH))!;
  const res = await module.read(new Database(":memory:"), new URL(`http://127.0.0.1${PATH}`))!;
  expect(res.status).toBe(200);
  return res.json();
};

test("without a listener (Linux, a test copy, a read-only dashboard) nothing works", async () => {
  expect(await get()).toEqual({ works: false, failed: false, taken: [] });
});

test("a taken key is listed with the key itself until the listener says it is free", async () => {
  const bundle = join(home.home, "bundle");
  await Bun.write(join(bundle, "keys"), "fake keys");
  await Bun.write(join(bundle, "version"), "0123456789ab");
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const print = (line: object) => { out.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`)); return Bun.sleep(20); };
  const proc: KeysProc = {
    stdin: { write: () => 0, flush: () => 0, end: () => 0 }, stdout: new ReadableStream({ start: (c) => void (out = c) }), exited: new Promise(() => {}), kill() {},
  };
  const keys = startKeys({ attach() {}, event() {} }, { platform: "darwin", supervised: true, bundle, folder: join(home.home, "keys"), configFile: join(home.home, "config.json"), after: () => () => {}, log: () => {}, spawn: () => proc });
  try {
    await Bun.sleep(20);
    const dictate = { id: "dictate", code: "KeyV", mods: ["ctrl", "alt"], why: "app" };
    await print({ ev: "taken", ...dictate });
    expect(await get()).toEqual({ works: true, failed: false, taken: [dictate] });
    await print({ ev: "free", id: "dictate" });
    expect(await get()).toEqual({ works: true, failed: false, taken: [] });
  } finally {
    keys.stop();
  }
});

test("with a listener it answers its state, and it is no write route", async () => {
  const keys = startKeys({ attach() {}, event() {} }, { platform: "darwin", supervised: true, bundle: join(home.home, "none"), configFile: join(home.home, "config.json"), after: () => () => {}, log: () => {} });
  try {
    expect(await get()).toMatchObject({ works: true, taken: [] });
  } finally {
    keys.stop();
  }
  expect(await get()).toMatchObject({ works: false });
  expect(["GET", "POST", "PUT"].some((m) => isWriteRoute(m, PATH))).toBe(false);
});
