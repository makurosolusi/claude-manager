import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { managersSettings } from "../src/config/config.managers.check.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { findSetting } from "../src/control/config.settings.ts";
import { soundSettingsOf } from "../src/sounds/sounds.config.ts";
import { defaultSound } from "../src/sounds/sounds.default.ts";
import { setEventSound } from "../src/sounds/sounds.store.ts";
import { SOUND_EVENTS, SOUND_KEYS, type SoundEvent } from "../src/sounds/sounds.types.ts";
import { soundsFixture } from "./sounds.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const all = (platform: NodeJS.Platform, env = {}) => Object.fromEntries(SOUND_EVENTS.map((e) => [e, defaultSound(e, platform, env)]));

test("a desktop starts with the app's sounds, the browser keeps the system one, turn ends are off", () => {
  const desktop = { confirm: "app:needs-you", request: "app:needs-you", message: "app:message", chat: "app:chat", report: "app:message", turn_end: null, all_done: null };
  expect(all("darwin")).toEqual({ ...desktop, browser_open: "system:Glass" });
  expect(all("win32")).toEqual({ ...desktop, browser_open: "system:Windows Notify System Generic" });
  for (const env of [{ DISPLAY: ":0" }, { WAYLAND_DISPLAY: "wayland-0" }]) expect(all("linux", env)).toEqual({ ...desktop, browser_open: "system:message" });
});

test("a headless box or an unknown OS starts with no sound at all: nobody to hear it", () => {
  for (const off of [all("linux"), all("freebsd")]) expect(Object.values(off)).toEqual(SOUND_EVENTS.map(() => null));
});

test("the owner's explicit setting wins over the default, including an explicit off", () => {
  expect(managersSettings({ soundConfirm: null } as never).settings.soundConfirm).toBeNull();
  expect(managersSettings({ soundConfirm: "system:Glass" } as never).settings.soundConfirm).toBe("system:Glass");
  for (const e of SOUND_EVENTS) expect(soundSettingsOf({}).events[e]).toBe(defaultSound(e));
});

describe("request and chat follow an old message = off", () => {
  const events = (c: object) => soundSettingsOf(c as Record<string, unknown>).events;

  test("off in the past keeps both off, a sound picked for one of them wins, and other choices do not reach them", () => {
    expect(events({ soundMessage: null })).toMatchObject({ message: null, request: null, chat: null, confirm: MANAGERS_DEFAULTS.soundConfirm });
    expect(events({ soundMessage: null, soundChat: "system:Basso" })).toMatchObject({ request: null, chat: "system:Basso" });
    expect(events({ soundMessage: "system:Basso" })).toMatchObject({ message: "system:Basso", request: MANAGERS_DEFAULTS.soundRequest, chat: MANAGERS_DEFAULTS.soundChat });
    expect(findSetting("soundChat")!.get({ soundMessage: null } as never)).toBeNull(); // `config get` says the same
  });

  test("a choice made now changes its own event only, both ways, and the default sound can be picked while message is off", async () => {
    const f = soundsFixture(ctx);
    const saved = async () => soundSettingsOf((await loadConfig()) as unknown as Record<string, unknown>).events;
    const set = (e: SoundEvent, id: string | null) => setEventSound(e, id, { systemDir: f.systemDir });
    // Fixed sounds instead of the machine's defaults, so this also holds on a headless one.
    f.config({ soundMessage: null });
    await set("request", "app:needs-you");
    expect(await saved()).toMatchObject({ message: null, request: "app:needs-you", chat: null });
    await set("message", "app:message");
    expect(await saved()).toMatchObject({ message: "app:message", request: "app:needs-you", chat: null });
    f.config({});
    const before = await saved();
    await set("message", "system:Basso");
    await set("message", null);
    expect(await saved()).toEqual({ ...before, message: null });
  });

  test("a key back at its default leaves the file", async () => {
    const f = soundsFixture(ctx);
    f.config({ soundChat: "system:Basso" });
    await setEventSound("chat", MANAGERS_DEFAULTS.soundChat, { systemDir: f.systemDir });
    expect(JSON.parse(readFileSync(join(ctx.app, "config.json"), "utf8"))).not.toHaveProperty(SOUND_KEYS.chat);
  });
});
