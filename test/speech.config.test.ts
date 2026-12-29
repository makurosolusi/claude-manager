import { describe, expect, test } from "bun:test";
import { runConfig } from "../src/commands/config.command.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { findSetting, goneSetting } from "../src/control/config.settings.ts";
import { HOST_ONLY_SECRETS } from "../src/secrets/secrets.names.ts";
import { OLD_KEYS } from "../src/speech/speech.catalog.ts";
import { bargeIn, cueSet, endOnLeave, livePreview, speakLang, speechSettings } from "../src/speech/speech.config.ts";
import { oldConfig } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The settings that are gone, as `config set` and `config list` treat them, are in speech.only.here.test.ts.

useTempHome();
const cfg = (speech: unknown, more: object = {}) => ({ speech, ...more }) as unknown as Config;

test("this computer listens and speaks, whatever was saved", () => {
  for (const c of [cfg(undefined), cfg({ listen: [], speak: "server" }), cfg({ auto: false, listen: ["groq"] }), oldConfig()]) expect(speechSettings(c)).toEqual({ listen: ["local"], speak: ["local"], auto: true });
});

test("a setting that is gone has no row and says why; any other unknown key does not", () => {
  for (const key of ["speech.primary.listen", "speech.primary.speak", "speech.models.speak.openai", "speech.voices.openrouter", "speech.baseUrls.openai", "speech.live", "speech.monthlyCapUsd", "voice.model"]) {
    expect(findSetting(key)).toBeUndefined();
    expect(goneSetting(key)).toBe(`${key} is gone: this computer listens and speaks by itself, nothing to set.`);
  }
  for (const key of ["speech.bargeIn", "voice.voice", "speech.nope"]) expect(goneSetting(key)).toBeUndefined();
});

test("the settings that stay, and what a broken value reads as", () => {
  expect([livePreview, bargeIn, endOnLeave, cueSet].map((f) => f(cfg(undefined)))).toEqual([true, true, false, "robot"]);
  expect([livePreview, bargeIn, endOnLeave, cueSet].map((f) => f(cfg({ livePreview: false, bargeIn: false, endOnLeave: true, cues: { set: "soft" } })))).toEqual([false, false, true, "soft"]);
  expect([livePreview, bargeIn, endOnLeave, cueSet].map((f) => f(cfg({ livePreview: "no", bargeIn: 0, endOnLeave: "yes", cues: 7 })))).toEqual([true, true, false, "robot"]);
});

test("the spoken language: the saved one, else the owner's", () => {
  expect([speakLang(cfg({}, { voice: { lang: "ja-JP" } })), speakLang(cfg({}, { ownerLanguage: "Indonesian" })), speakLang(cfg({}, { ownerLanguage: "French" }))]).toEqual(["ja", "id", "fr"]);
});

// Regression guard: withDefaults once dropped the nested `voice` field; `speech` must survive a load and other writes.
describe("persist", () => {
  const set = (key: string, value: string) => runConfig(["set", key, value], { out: () => {}, env: {} });
  test("nested keys save through dotted paths, read back, and survive another write", async () => {
    expect(await set("speech.cues.set", "soft")).toBe(0);
    expect(await set("speech.endOnLeave", "true")).toBe(0);
    expect(await set("storePromptText", "false")).toBe(0);
    const c = await loadConfig();
    expect([cueSet(c), endOnLeave(c)]).toEqual(["soft", true]);
  });
});

test("every old key that may still be in the vault is host-only, so agents can't read it", () => {
  expect(OLD_KEYS.map((k) => k.id).sort()).toEqual(["groq", "openai", "openrouter", "server"]);
  for (const k of OLD_KEYS) expect(HOST_ONLY_SECRETS).toContain(k.keyName);
});
