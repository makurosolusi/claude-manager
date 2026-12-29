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

// Whether the live words are written, as the page reads it: the switch from GET /api/config, and whether this computer can from GET /api/speech.

const T = 1_000_000;
const realFetch = globalThis.fetch;
let asked: string[] = [];
let rows: { key: string; value: unknown }[] = [];
let onlyHere: string | undefined;
let speechDown = false;
let configDown = false;
let warn: ReturnType<typeof spyOn<Console, "warn">>;

beforeEach(() => {
  [asked, rows, onlyHere, speechDown, configDown] = [[], [], "ready", false, false];
  resetLiveOptions();
  warn = spyOn(console, "warn").mockImplementation(() => {});
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url === "/api/session") return Response.json({ token: "tok" }); // test-only token
    asked.push(url);
    if (url === "/api/config" && !configDown) return Response.json({ settings: rows });
    if (url === "/api/speech" && !speechDown) return Response.json({ live: { source: "local", onlyHere } });
    return Response.json({ error: "down" }, { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  warn.mockRestore();
  resetLiveOptions();
});

describe("who writes the live words", () => {
  test("this computer once it can; both answers are kept ten seconds", async () => {
    expect(await relayedLive(T)).toBe("local");
    onlyHere = "waiting";
    expect(await relayedLive(T + 9_999)).toBe("local");
    expect(asked).toEqual(["/api/config", "/api/speech"]);
    expect(await relayedLive(T + 10_000)).toBeNull();
    expect(asked).toHaveLength(4);
  });

  test.each(["waiting", undefined])("while it can't (%s) nobody does: the browser's recogniser is no stand-in", async (state) => {
    onlyHere = state;
    expect([await relayedLive(T), await liveFromSettings(T)]).toEqual([null, null]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("a browser that has a recogniser: it is never made, the preview goes on through our own host", async () => {
    let made = 0;
    const g = globalThis as Record<string, unknown>;
    const names = ["SpeechRecognition", "webkitSpeechRecognition"];
    for (const n of names) g[n] = class { constructor() { made++; } };
    try {
      const failed: string[] = [];
      (await liveFromSettings(T))!.start(() => {}, (why) => failed.push(why));
      expect([failed, made]).toEqual([["this computer could not write them"], 0]);
    } finally { for (const n of names) delete g[n]; }
  });

  test("switched off: one request and no live words, also when GET /api/speech would fail", async () => {
    rows = [{ key: "speech.livePreview", value: false }];
    speechDown = true;
    expect([await relayedLive(T), await liveFromSettings(T)]).toEqual([null, null]);
    expect(asked).toEqual(["/api/config"]);
  });

  test.each(["speech", "config"])("GET /api/%s fails: no live words, told in the console and asked again after a second", async (which) => {
    [speechDown, configDown] = [which === "speech", which === "config"];
    expect(await relayedLive(T)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    [speechDown, configDown] = [false, false];
    const before = asked.length;
    expect(await relayedLive(T + 999)).toBeNull();
    expect(asked).toHaveLength(before);
    expect(await relayedLive(T + 1_000)).toBe("local");
  });

  test.each(["browser", "openai", "server"] as const)("the real answers with %s still saved from before: this computer or nobody", async (saved) => {
    process.env.CM_LOCAL_SPEECH = "on";
    let here = false;
    const files: LocalFiles = { here: () => here, fetch: () => undefined, state: () => ({ state: "missing", done: 0, total: 1 }) };
    const config = { speech: { live: saved, primary: { listen: saved } } } as unknown as Config;
    mkdirSync(dirname(configPath()), { recursive: true });
    writeFileSync(configPath(), JSON.stringify(config));
    const url = "http://127.0.0.1:5757/api/config";
    globalThis.fetch = (async (input: unknown) => (String(input) === "/api/config"
      ? (await configModule.read!(null as never, new URL(url), new Request(url), null as never, 5757))!
      : Response.json({ live: liveUse([], config, T, files) }))) as typeof fetch;
    try {
      expect([await relayedLive(T), await liveFromSettings(T)]).toEqual([null, null]);
      here = true;
      resetLiveOptions();
      expect(await relayedLive(T)).toBe("local");
    } finally { process.env.CM_LOCAL_SPEECH = "off"; }
  });
});
