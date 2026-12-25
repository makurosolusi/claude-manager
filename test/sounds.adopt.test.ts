import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkSounds } from "../src/commands/doctor.sounds.ts";
import { adoptLegacy, findAdoptable, findLegacy, readLegacy } from "../src/sounds/sounds.legacy.ts";
import { soundSettingsOf } from "../src/sounds/sounds.config.ts";
import { soundsFixture } from "./sounds.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const settingsFile = () => join(ctx.claude, "settings.json");
const hook = (command: string) => ({ type: "command", command });

/** The owner's own hand-written sound hooks, plus hooks that are not sounds. */
function ownerSettings(sounds: string) {
  mkdirSync(sounds, { recursive: true });
  writeFileSync(join(sounds, "confirm.mp3"), "confirm-bytes");
  writeFileSync(join(sounds, "end-turn.mp3"), "end-bytes");
  const settings = {
    theme: "dark",
    hooks: {
      Notification: [{ hooks: [hook(`afplay ${sounds}/confirm.mp3`)] }],
      Stop: [
        { hooks: [hook("/usr/bin/true")] },
        { hooks: [hook(`afplay "${sounds}/end-turn.mp3" &`), hook("echo kept")] },
      ],
      PreToolUse: [{ matcher: "Bash", hooks: [hook("/usr/bin/true")] }],
    },
  };
  mkdirSync(ctx.claude, { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  return settings;
}

test("detection finds plain afplay/paplay/aplay hooks on Notification and Stop, not compound commands", () => {
  const found = findLegacy({ hooks: {
    Notification: [{ hooks: [hook("afplay /s/a.mp3"), hook("afplay /s/b.mp3 && curl evil"), hook("notify-send hi")] }],
    Stop: [{ hooks: [{ type: "command", command: "/usr/bin/paplay", args: ["--volume=40000", "/s/c.wav"] }] }, { hooks: [hook("aplay -q /s/d.wav")] }],
    SessionStart: [{ hooks: [hook("afplay /s/e.mp3")] }],
  } });
  expect(found).toEqual([
    { event: "Notification", file: "/s/a.mp3", index: 0 },
    { event: "Stop", file: "/s/c.wav", index: 0 },
    { event: "Stop", file: "/s/d.wav", index: 1 },
  ]);
});

test("adopt backs up, copies the files, sets the three events and removes only those hook entries", async () => {
  const f = soundsFixture(ctx);
  const src = join(ctx.home, "owner-sounds");
  const before = ownerSettings(src);
  expect(await readLegacy()).toHaveLength(2);
  const result = await adoptLegacy({ systemDir: f.systemDir });
  expect(result.adopted.map((a) => [a.event, a.id])).toEqual([["Notification", "custom:confirm.mp3"], ["Stop", "custom:end-turn.mp3"]]);
  expect(readFileSync(result.backup!, "utf8")).toBe(JSON.stringify(before, null, 2)); // backup is the file as it was
  const after = JSON.parse(readFileSync(settingsFile(), "utf8"));
  expect(after).toEqual({
    theme: "dark",
    hooks: {
      Stop: [{ hooks: [hook("/usr/bin/true")] }, { hooks: [hook("echo kept")] }],
      PreToolUse: before.hooks.PreToolUse,
    },
  });
  expect(readdirSync(join(ctx.app, "sounds")).sort()).toEqual(["confirm.mp3", "end-turn.mp3"]);
  const cfg = soundSettingsOf(JSON.parse(readFileSync(join(ctx.app, "config.json"), "utf8")));
  expect(cfg.events).toMatchObject({ confirm: "custom:confirm.mp3", report: "custom:end-turn.mp3", turn_end: "custom:end-turn.mp3", all_done: "custom:end-turn.mp3" }); // Notification and Stop hooks only: the message sound is not theirs
  expect(await readLegacy()).toEqual([]);
  expect((await adoptLegacy({ systemDir: f.systemDir })).adopted).toEqual([]); // second run: nothing left
});

test.each(["system:Glass", null])("adopt leaves a report sound the owner picked (%p) and still moves the Stop hook", async (picked) => {
  const f = soundsFixture(ctx);
  ownerSettings(join(ctx.home, "owner-sounds"));
  f.config({ soundReport: picked });
  expect((await adoptLegacy({ systemDir: f.systemDir })).adopted.map((a) => a.event)).toEqual(["Notification", "Stop"]);
  const { events } = soundSettingsOf(JSON.parse(readFileSync(join(ctx.app, "config.json"), "utf8")));
  expect(events).toMatchObject({ report: picked, turn_end: "custom:end-turn.mp3" });
});

test("a hook whose file is gone stays, and nothing is written for it", async () => {
  mkdirSync(ctx.claude, { recursive: true });
  const text = JSON.stringify({ hooks: { Stop: [{ hooks: [hook(`afplay ${ctx.home}/gone.mp3`)] }] } });
  writeFileSync(settingsFile(), text);
  const r = await adoptLegacy();
  expect(r.adopted).toEqual([]);
  expect(r.skipped[0]!.reason).toContain("cannot read");
  expect(r.backup).toBeNull();
  expect(readFileSync(settingsFile(), "utf8")).toBe(text);
});

test("doctor warns about double sounds only when both are on, and names the fix", async () => {
  const f = soundsFixture(ctx);
  ownerSettings(join(ctx.home, "owner-sounds"));
  f.config({ soundConfirm: null }); // the owner turned the desktop default off
  expect(await checkSounds()).toEqual([]); // managed sounds are off
  f.config({ soundConfirm: "system:Glass" });
  const [warn] = await checkSounds();
  expect(warn).toMatchObject({ ok: "warn" });
  expect(warn!.label).toContain("sounds would play twice");
  expect(warn!.label).toContain('claude-manager sounds adopt');
  f.config({}); // adopt leaves a sound the owner already chose alone
  await adoptLegacy({ systemDir: f.systemDir });
  expect(await checkSounds()).toEqual([]);
});
