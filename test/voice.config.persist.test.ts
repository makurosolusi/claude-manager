import { expect, test } from "bun:test";
import { runConfig } from "../src/commands/config.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { voiceSettings } from "../src/voice/voice.config.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const set = (key: string, value: string) => runConfig(["set", key, value], { out: () => {}, env: {} });
const read = async () => voiceSettings(await loadConfig());

// Regression: config.json kept `voice`, but loadConfig dropped it, so every voice setting read back as its default.
test("voice.whenPresent and voice.telegram save and read back, on and off again", async () => {
  expect(await set("voice.whenPresent", "true")).toBe(0);
  expect((await read()).whenPresent).toBe(true);
  expect(await set("voice.telegram", "true")).toBe(0);
  expect(await read()).toMatchObject({ whenPresent: true, telegram: true }); // a second voice write keeps the first

  expect(await set("voice.whenPresent", "false")).toBe(0);
  expect(await read()).toMatchObject({ whenPresent: false, telegram: true });
  expect(await set("voice.telegram", "false")).toBe(0);
  expect(await read()).toMatchObject({ whenPresent: false, telegram: false });
});

test("a voice setting survives a write to another setting", async () => {
  await set("voice.awayMin", "12");
  await set("storePromptText", "false");
  expect((await read()).awayMin).toBe(12);
});
