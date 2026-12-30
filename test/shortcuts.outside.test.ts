import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { runConfig } from "../src/commands/config.command.ts";
import { configPath } from "../src/config/config.store.ts";
import { OUTSIDE_ACTIONS, outsideKey, outsideKeys, type OutsideKey } from "../src/shortcuts/shortcuts.defaults.ts";
import { pressOf, setOverrides } from "../src/web/lib/shortcuts.keys.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
afterAll(() => setOverrides([]));

const key = (id: OutsideKey["id"], code: string, ...mods: OutsideKey["mods"]): OutsideKey => ({ id, code, mods });
const DICTATE = key("dictate", "KeyV", "ctrl", "alt");
const CONVERSATION = key("conversation", "KeyV", "ctrl", "alt", "shift");
const END = key("endConversation", "KeyE", "ctrl", "alt", "shift");
const REPLIES = key("replies", "KeyS", "ctrl", "alt", "shift");
const DEFAULT_KEYS = [DICTATE, CONVERSATION, END, REPLIES];

const CASES: [string[], OutsideKey[]][] = [
  [[], DEFAULT_KEYS],
  [["dictate=Alt+Shift+KeyX"], [key("dictate", "KeyX", "ctrl", "alt", "shift"), CONVERSATION, END, REPLIES]],
  [["dictate=Mod+Shift+KeyD"], [key("dictate", "KeyD", "ctrl", "shift", "cmd"), CONVERSATION, END, REPLIES]],
  [["dictate=Alt+KeyD"], DEFAULT_KEYS],
  [["nope=Alt+KeyX"], DEFAULT_KEYS],
  [[""], DEFAULT_KEYS],
  [["dictate="], DEFAULT_KEYS],
  [["conversation=Alt+KeyV"], [DICTATE, END, REPLIES]],
  [["dictate=Alt+KeyX", "dictate=Alt+KeyY"], [key("dictate", "KeyY", "ctrl", "alt"), CONVERSATION, END, REPLIES]],
];

test.each(CASES)("the outside keys for %j", (entries, expected) => {
  expect(outsideKeys(entries)).toEqual(expected);
});

test.each(CASES)("the page and the outside keys agree for %j", (entries) => {
  setOverrides(entries);
  const outside = outsideKeys(entries);
  for (const id of OUTSIDE_ACTIONS) {
    const p = pressOf(id, true);
    const page = p.key ? { id, ...outsideKey({ code: p.code, alt: p.altKey, shift: p.shiftKey, mod: p.metaKey }) } : undefined;
    expect(outside.find((k) => k.id === id)).toEqual(page);
  }
});

async function cli(args: string[]) {
  const lines: string[] = [];
  const code = await runConfig([...args, "--json"], { out: (t) => void lines.push(t), env: {} });
  return { code, json: JSON.parse(lines.at(-1)!) };
}

test("shortcutsOutside is on unless stored as false", async () => {
  expect((await cli(["get", "shortcutsOutside"])).json.setting).toMatchObject({ value: true, default: true, type: "bool" });
  expect((await cli(["set", "shortcutsOutside", "false"])).code).toBe(0);
  expect(JSON.parse(readFileSync(configPath(), "utf8")).shortcutsOutside).toBe(false);
  expect((await cli(["get", "shortcutsOutside"])).json.setting.value).toBe(false);
  writeFileSync(configPath(), JSON.stringify({ shortcutsOutside: "no" }));
  expect((await cli(["get", "shortcutsOutside"])).json.setting.value).toBe(true);
});
