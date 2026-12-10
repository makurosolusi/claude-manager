import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { addSoundFile } from "../src/sounds/sounds.catalog.ts";
import { adoptLegacy, findLegacy } from "../src/sounds/sounds.legacy.ts";
import { soundsFixture } from "./sounds.fixture.ts";
import { useTempHome } from "./test.home.ts";

// QA regression tests for notification sounds. Each one fails today on purpose (see the comment above it).

const ctx = useTempHome();
const hook = (command: string) => ({ type: "command", command });

function writeSettings(settings: object): string {
  mkdirSync(ctx.claude, { recursive: true });
  const path = join(ctx.claude, "settings.json");
  writeFileSync(path, JSON.stringify(settings, null, 2));
  return path;
}

const soundFile = (name: string) => {
  const dir = join(ctx.home, "owner-sounds");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), "bytes");
  return join(dir, name);
};

// BUG 1: two identical `afplay <file>` hooks on Stop: the second is reported in `skipped` ("this hook stays"), yet
// removeLegacy deletes every hook that plays the file. The report (and the dashboard toast "2 hooks were left in place") lies.
test("adopt: a hook reported as skipped is still in settings.json", async () => {
  const f = soundsFixture(ctx);
  const end = soundFile("end-turn.mp3");
  const path = writeSettings({ hooks: { Stop: [{ hooks: [hook(`afplay ${end}`)] }, { hooks: [hook(`afplay ${end}`)] }] } });
  const r = await adoptLegacy({ systemDir: f.systemDir, settingsPath: path });
  const left = findLegacy(JSON.parse(await Bun.file(path).text()));
  expect(left.length).toBe(r.skipped.length);
});

// BUG 2: the Notification sound is the `permission_prompt` one, but adopt takes a hook with any matcher (here
// `idle_prompt`), moves it to `confirm` and deletes it: the owner's idle sound is lost and a permission sound appears.
test("adopt: a Notification hook for another notification type (idle_prompt) is left alone", async () => {
  const f = soundsFixture(ctx);
  const idle = soundFile("idle.mp3");
  const path = writeSettings({ hooks: { Notification: [{ matcher: "idle_prompt", hooks: [hook(`afplay ${idle}`)] }] } });
  const r = await adoptLegacy({ systemDir: f.systemDir, settingsPath: path });
  expect(r.adopted).toEqual([]);
  expect(findLegacy(JSON.parse(await Bun.file(path).text()))).toHaveLength(1);
});

// BUG 3: `sounds add <directory>` leaks a raw EISDIR (readFileSync) instead of a CliError like the unreadable-file case.
test("sounds add of a directory is a clear CliError, not a raw read error", () => {
  const dir = join(ctx.home, "a-folder.mp3");
  mkdirSync(dir, { recursive: true });
  expect(() => addSoundFile(dir)).toThrow(CliError);
});
