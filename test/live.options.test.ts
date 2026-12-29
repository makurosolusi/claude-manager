import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Config, configPath } from "../src/config/config.store.ts";
import { configModule } from "../src/server/config.api.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { liveUse } from "../src/speech/speech.live.meter.ts";
import { liveFromSettings, relayedLive, resetLiveOptions } from "../src/web/lib/live.options.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

// Who writes the live words, as the page reads it: the chosen source from GET /api/config, and for this computer whether it can from GET /api/speech.

const T = 1_000_000;
const realFetch = globalThis.fetch;
let asked: string[] = [];
let rows: { key: string; value: unknown }[] = [];
let source = "browser";
let speechDown = false;
let warn: ReturnType<typeof spyOn<Console, "warn">>;

beforeEach(() => {
  asked = [];
  rows = [];
  source = "browser";
  speechDown = false;
  resetLiveOptions();
  warn = spyOn(console, "warn").mockImplementation(() => {});
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url === "/api/session") return Response.json({ token: "tok" });
    asked.push(url);
    if (url === "/api/config") return Response.json({ settings: rows });
    if (url === "/api/speech" && !speechDown) return Response.json({ live: { source } });
    return Response.json({ error: "down" }, { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  warn.mockRestore();
  resetLiveOptions();
});
const choose = (value: string, on = true) => { rows = [{ key: "speech.live", value }, { key: "speech.livePreview", value: on }]; };

describe("who writes the live words", () => {
  test("a fresh install without the files: the browser, though this computer is chosen", async () => {
    choose("local");
    expect(await relayedLive(T)).toBeNull();
    expect(await liveFromSettings(T)).not.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  test("the files are here: this computer; both answers are kept ten seconds", async () => {
    choose("local");
    source = "local";
    expect(await relayedLive(T)).toBe("local");
    source = "browser";
    expect(await relayedLive(T + 9_999)).toBe("local");
    expect(asked).toEqual(["/api/config", "/api/speech"]);
    expect(await relayedLive(T + 10_000)).toBeNull();
    expect(asked).toHaveLength(4);
  });

  for (const [chosen, writer] of [["openai", "openai"], ["server", "server"], ["browser", null]] as const) {
    test(`${chosen}: one request`, async () => {
      choose(chosen);
      expect(await relayedLive(T)).toBe(writer);
      expect(asked).toEqual(["/api/config"]);
    });
  }

  test("GET /api/speech fails: no live words, told in the console and asked again after a second", async () => {
    choose("local");
    source = "local";
    speechDown = true;
    expect(await relayedLive(T)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    speechDown = false;
    expect(await relayedLive(T + 999)).toBeNull();
    expect(asked).toHaveLength(2);
    expect(await relayedLive(T + 1_000)).toBe("local");
  });

  test("only this computer may write: while it cannot there is no preview, once it can the browser is still never used", async () => {
    let onlyHere = "waiting";
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => (String(input) === "/api/speech" ? Response.json({ live: { source: "local", onlyHere } }) : real(input as string))) as typeof fetch;
    choose("local");
    expect([await relayedLive(T), await liveFromSettings(T)]).toEqual([null, null]);
    onlyHere = "ready";
    resetLiveOptions();
    expect(await relayedLive(T)).toBe("local");
    const failed: string[] = [];
    (await liveFromSettings(T))!.start(() => {}, (why) => failed.push(why));
    expect(failed).toEqual(["this computer could not write them"]);
  });

  test("GET /api/config fails once: no browser recogniser in between, this computer writes after the retry", async () => {
    let down = true;
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      if (String(input) === "/api/config" && down) return Response.json({ error: "down" }, { status: 500 });
      return String(input) === "/api/speech" ? Response.json({ live: { source: "local", onlyHere: "ready" } }) : real(input as string);
    }) as typeof fetch;
    choose("local");
    expect([await relayedLive(T), await liveFromSettings(T)]).toEqual([null, null]);
    down = false;
    expect(await relayedLive(T + 1_000)).toBe("local");
  });

  for (const saved of ["browser", "openai", "server"] as const) {
    test(`the config route with ${saved} still saved from before: the page never makes a browser recogniser`, async () => {
      process.env.CM_LOCAL_SPEECH = "on";
      let here = false;
      const files: LocalFiles = { here: () => here, fetch: () => undefined, state: () => ({ state: "missing", done: 0, total: 1 }) };
      const config = { speech: { live: saved, primary: { listen: saved } } } as unknown as Config;
      mkdirSync(dirname(configPath()), { recursive: true });
      writeFileSync(configPath(), JSON.stringify(config));
      const url = "http://127.0.0.1:5757/api/config";
      const route = async () => (await configModule.read!(null as never, new URL(url), new Request(url), null as never, 5757))!;
      const real = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        if (String(input) === "/api/config") return await route();
        return String(input) === "/api/speech" ? Response.json({ live: liveUse([], config, T, files) }) : real(input as string);
      }) as typeof fetch;
      try {
        expect([await relayedLive(T), await liveFromSettings(T)]).toEqual([null, null]);
        here = true;
        resetLiveOptions();
        expect(await relayedLive(T)).toBe("local");
        const failed: string[] = [];
        (await liveFromSettings(T))!.start(() => {}, (why) => failed.push(why));
        expect(failed).toEqual(["this computer could not write them"]);
      } finally { process.env.CM_LOCAL_SPEECH = "off"; }
    });
  }

  test("GET /api/speech fails while live words are off: they stay off", async () => {
    choose("local", false);
    speechDown = true;
    expect(await liveFromSettings(T)).toBeNull();
  });
});
