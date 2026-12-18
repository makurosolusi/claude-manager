import { expect, test } from "bun:test";
import { managersSettings } from "../src/config/config.managers.check.ts";
import { defaultConfirmSound } from "../src/sounds/sounds.default.ts";

test("the confirm sound is on for a desktop with a display and off for a headless box", () => {
  expect(defaultConfirmSound("darwin", {})).toBe("system:Glass");
  expect(defaultConfirmSound("win32", {})).toStartWith("system:");
  expect(defaultConfirmSound("linux", { DISPLAY: ":0" })).toBe("system:message");
  expect(defaultConfirmSound("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe("system:message");
  expect(defaultConfirmSound("linux", {})).toBeNull(); // a VPS: nobody to hear it
  expect(defaultConfirmSound("freebsd", {})).toBeNull();
});

test("the owner's explicit setting wins over the default, including an explicit off", () => {
  expect(managersSettings({ soundConfirm: null } as never).settings.soundConfirm).toBeNull();
  expect(managersSettings({ soundConfirm: "custom:ding.mp3" } as never).settings.soundConfirm).toBe("custom:ding.mp3");
  expect(managersSettings({} as never).settings.soundConfirm).toBe(defaultConfirmSound());
});
