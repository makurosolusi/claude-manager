import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { API_MODULES, isWriteRoute } from "../src/server/api.routes.ts";
import { startKeys } from "../src/server/keys.child.ts";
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
