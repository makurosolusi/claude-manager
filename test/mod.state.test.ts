import { describe, expect, test } from "bun:test";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modStatePath, readModState, writeModState, type ModState } from "../src/mod/mod.state.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const state: ModState = {
  version: 1,
  routing: "saver",
  planGuard: true,
  tiers: { basic: "claude-haiku-5-5", work: "claude-sonnet-5-5", think: "claude-opus-5-5" },
  perManager: { "s-1": { saver: true, dropPrompts: true, model: "haiku" } },
};

describe("mod state", () => {
  test("writes appDir/host/mod/state.json (0600, dir 0700) and reads it back", () => {
    expect(readModState()).toBeUndefined();
    writeModState(state);
    expect(modStatePath()).toBe(join(ctx.app, "host", "mod", "state.json"));
    expect(statSync(modStatePath()).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(modStatePath())).mode & 0o777).toBe(0o700);
    expect(readModState()).toEqual(state);
  });

  test("a rewrite replaces the file and leaves no tmp file", () => {
    writeModState(state);
    writeModState({ ...state, routing: "off", perManager: {} });
    expect(readModState()?.routing).toBe("off");
    expect(readdirSync(dirname(modStatePath()))).toEqual(["state.json"]);
  });

  test("broken JSON throws with the path", () => {
    writeModState(state);
    writeFileSync(modStatePath(), "{oops");
    expect(() => readModState()).toThrow(modStatePath());
  });
});
