import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadManifest, saveManifest } from "../src/install/install.manifest.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { soundHooks } from "../src/install/sound.hooks.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const settingsFile = () => join(ctx.claude, "settings.json");
const readSettings = () => JSON.parse(readFileSync(settingsFile(), "utf8"));
const soundCommands = (hooks: { hooks: { args?: string[] }[] }[] = []) =>
  hooks.filter((g) => g.hooks.some((h) => h.args?.includes("sound")));

test("the sound hook groups: PermissionRequest (no matcher) and Stop, async, exec form", () => {
  const [notify, stop] = soundHooks(process.execPath, true);
  expect(notify!.event).toBe("PermissionRequest");
  expect(notify!.group.matcher).toBeUndefined();
  expect(notify!.group.hooks[0]!.args!.slice(-3)).toEqual(["hook", "sound", "confirm"]);
  expect(stop!.event).toBe("Stop");
  expect(stop!.group.matcher).toBeUndefined();
  expect(stop!.group.hooks[0]!.args!.slice(-3)).toEqual(["hook", "sound", "stop"]);
  for (const h of [notify, stop]) expect(h!.group.hooks[0]).toMatchObject({ type: "command", async: true });
});

test("install adds them once beside the owner's own hooks; a re-install does not duplicate; uninstall restores the file", async () => {
  mkdirSync(ctx.claude, { recursive: true });
  const original = '{"hooks":{"PermissionRequest":[{"hooks":[{"type":"command","command":"/usr/bin/true"}]}]},"theme":"dark"}';
  writeFileSync(settingsFile(), original);
  const target = resolveTarget("user");
  await install(target, await loadConfig());
  await install(target, await loadConfig());
  const hooks = readSettings().hooks;
  expect(hooks.PermissionRequest).toHaveLength(2);
  expect(hooks.PermissionRequest[0].hooks[0].command).toBe("/usr/bin/true");
  expect(soundCommands(hooks.PermissionRequest)).toHaveLength(1);
  expect(soundCommands(hooks.Stop)).toHaveLength(1);
  await uninstall(target);
  expect(readFileSync(settingsFile(), "utf8")).toBe(original);
});

test("uninstall leaves no sound hook when there was no settings file", async () => {
  const target = resolveTarget("user");
  await install(target, await loadConfig());
  expect(soundCommands(readSettings().hooks.PermissionRequest)).toHaveLength(1);
  await uninstall(target);
  expect(existsSync(settingsFile())).toBe(false);
});

test("an install over an older version replaces its Notification sound hook, and leaves the owner's own", async () => {
  const target = resolveTarget("user");
  await install(target, await loadConfig());
  const old = { matcher: "permission_prompt", hooks: soundHooks(process.execPath, true)[0]!.group.hooks };
  const mine = { hooks: [{ type: "command", command: "/usr/bin/true" }] };
  const settings = readSettings();
  settings.hooks.Notification = [mine, old];
  writeFileSync(settingsFile(), JSON.stringify(settings));
  const manifest = await loadManifest();
  const rec = Object.values(manifest.installs)[0]!;
  rec.hooks!.push({ event: "Notification", group: old });
  await saveManifest(manifest);
  await install(target, await loadConfig());
  const after = readSettings().hooks;
  expect(after.Notification).toEqual([mine]);
  expect(soundCommands(after.PermissionRequest)).toHaveLength(1);
  expect(Object.values((await loadManifest()).installs)[0]!.hooks!.some((h) => h.event === "Notification")).toBe(false);
});
