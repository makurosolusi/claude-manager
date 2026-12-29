import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { LOCAL_BASE, localHere } from "../src/speech/local/local.here.ts";
import { localSupported } from "../src/speech/local/local.pins.ts";
import { LOCAL_BASE as RUN_BASE } from "../src/speech/local/local.run.ts";
import { ownLang } from "../src/speech/speech.config.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { transcribe } from "../src/speech/speech.listen.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { listenTotalMs } from "../src/telegram/telegram.listen.ts";
import { fakeEngine, fakeFiles } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Which language and model the engine of this computer is asked for, and how long it may take. Its files are here; what happens while
// they are not is in speech.here.files.test.ts.

useTempHome();
const cfg = (ownerLanguage?: string) => ({ ownerLanguage }) as unknown as Config;
beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

test.each([["Spanish", "es", "tinyasr-en-es-it-pt"], ["Malay", "ms", "tinyasr-id-ms"], ["Indonesian", "id", "tinyasr-id-ms"]])("an owner who speaks %s is heard in %s by %s, for free", async (ownerLanguage, lang, model) => {
  const net = fakeEngine();
  const rows: UsageRow[] = [];
  const r = await transcribe(new Uint8Array([1]), "audio/ogg", { seconds: 4 }, { lang: ownLang(cfg(ownerLanguage)), health: new SpeechHealth(), files: fakeFiles(), fetch: net.fetch, usage: (row) => void rows.push(row) });
  expect(r).toMatchObject({ text: "halo dunia", via: "local", notice: null });
  expect(net.calls).toEqual([{ path: "/audio/transcriptions", model, lang }]);
  expect(rows).toMatchObject([{ id: "local", role: "listen", ok: true, usd: 0 }]);
});

describe("the time a voice note may take", () => {
  test("is never shorter than the engine's own limit", () => {
    expect(listenTotalMs(4)).toBe(147_000); // 135 s + 2 s + 10 s
    expect(listenTotalMs(600)).toBe(445_000);
  });
});

test("where the engine can't run (musl) or is turned off, this computer is not here", () => {
  expect(localHere(() => localSupported("linux", "x64", true))).toBe(false);
  process.env.CM_LOCAL_SPEECH = "off";
  expect(localHere()).toBe(false);
});

test("the light module and the engine mean the same address", () => expect(LOCAL_BASE).toBe(RUN_BASE));
