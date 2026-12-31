import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { runConfig } from "../src/commands/config.command.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { localVoice } from "../src/speech/speech.local.ts";
import { voiceSettings } from "../src/voice/voice.config.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const set = (key: string, value: string) => runConfig(["set", key, value], { out: () => {}, env: {} });
const read = async () => voiceSettings(await loadConfig());

// Regression: config.json kept `voice`, but loadConfig dropped it, so every voice setting read back as its default.
test("voice.whenPresent and voice.where save and read back, on and off again", async () => {
  expect(await set("voice.whenPresent", "true")).toBe(0);
  expect((await read()).whenPresent).toBe(true);
  expect(await set("voice.where", "browser")).toBe(0);
  expect(await read()).toMatchObject({ whenPresent: true, where: "browser" }); // a second voice write keeps the first

  expect(await set("voice.whenPresent", "false")).toBe(0);
  expect(await read()).toMatchObject({ whenPresent: false, where: "browser" });
  expect(await set("voice.where", "auto")).toBe(0);
  expect(await read()).toMatchObject({ whenPresent: false, where: "auto" });
});

test("a voice setting survives a write to another setting", async () => {
  await set("voice.awayMin", "12");
  await set("storePromptText", "false");
  expect((await read()).awayMin).toBe(12);
});

test("F2 speaks until the owner picks another voice, also in place of one this computer does not have", async () => {
  expect((await read()).voice).toBe("F2");
  expect(localVoice("alloy")).toBe("F2");
  await set("voice.voice", "F3");
  expect(localVoice((await read()).voice)).toBe("F3");
});

test("a config.json from before Telegram voice notes were removed still loads: voice.telegram is ignored, where=telegram reads as auto", async () => {
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ voice: { telegram: true, where: "telegram", awayMin: 7 } }));
  const s = await read();
  expect(s).toMatchObject({ where: "auto", awayMin: 7 });
  expect(s).not.toHaveProperty("telegram");
  expect(await set("voice.whenPresent", "true")).toBe(0); // the next write works too
  expect((await read()).whenPresent).toBe(true);
  await expect(set("voice.telegram", "true")).rejects.toThrow('no setting "voice.telegram"'); // the old switch is gone
});
