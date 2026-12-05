import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { ownedPath, readOwned, writeOwned } from "../src/host/host.owned.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

const A = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const B = "bbbbbbbb-0000-4000-8000-000000000002"; // test-only

describe("owned.json", () => {
  useTempHome();

  test("missing file reads as empty; a write round-trips with mode 0600", () => {
    expect(readOwned()).toEqual({});
    writeOwned({ [A]: 4242 });
    expect(readOwned()).toEqual({ [A]: 4242 });
    expectMode(ownedPath(), 0o600);
  });

  test("a rewrite is seen even right after a cached read", () => {
    writeOwned({ [A]: 1 });
    expect(readOwned()).toEqual({ [A]: 1 });
    writeOwned({ [B]: 2 });
    expect(readOwned()).toEqual({ [B]: 2 });
  });

  test("broken JSON throws with the path", () => {
    writeOwned({});
    writeFileSync(ownedPath(), "{nope");
    expect(() => readOwned()).toThrow(ownedPath());
  });
});
