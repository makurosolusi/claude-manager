import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { managersSettings } from "../src/config/config.managers.ts";
import { findSetting, SETTINGS } from "../src/control/config.settings.ts";
import { parseSetting } from "../src/control/config.change.ts";
import { eventsPath } from "../src/events/events.log.ts";
import { autopilotOn, recordAutopilot } from "../src/policy/autopilot.record.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { AUTOPILOT_HELP, AutopilotSwitch } from "../src/web/components/managers.autopilot.tsx";

let dir: string;
const saved = process.env.CLAUDE_MANAGER_HOME;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "autopilot-")); process.env.CLAUDE_MANAGER_HOME = dir; });
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = saved;
  rmSync(dir, { recursive: true, force: true });
});
const writeConfig = (text: string) => writeFileSync(join(dir, "config.json"), text);

test("autopilot is on by default, off only when explicitly false", () => {
  expect(autopilotOn()).toBe(true); // no config file
  writeConfig("{}");
  expect(autopilotOn()).toBe(true);
  writeConfig('{"autopilot": false}');
  expect(autopilotOn()).toBe(false);
  writeConfig('{"autopilot": true}');
  expect(autopilotOn()).toBe(true);
});

test("an unreadable config reads as off", () => {
  writeConfig("{not json");
  expect(autopilotOn()).toBe(false);
});

test("config set parses on/off and the setting reads back", () => {
  const s = findSetting("autopilot")!;
  expect(SETTINGS.filter((x) => x.key === "autopilot")).toHaveLength(1);
  expect(s.default).toBe(true);
  expect(parseSetting(s, "off")).toBe(false);
  expect(parseSetting(s, "on")).toBe(true);
  expect(s.get({ autopilot: false } as never)).toBe(false);
  expect(s.get({} as never)).toBe(true);
});

test("the check rejects a non-boolean and falls back to on", () => {
  const r = managersSettings({ autopilot: "yes" } as never);
  expect(r.settings.autopilot).toBe(true);
  expect(r.warnings[0]).toStartWith("autopilot: must be a boolean");
});

test("recordAutopilot writes a did-it-myself decision and an event", async () => {
  await recordAutopilot("recovered", "/work/app", "Resumed manager m1 after a crash");
  const [rec] = readDecisions().items;
  expect(rec).toMatchObject({ worker: "autopilot", decision: "did-it-myself", project: "/work/app", reason: "Resumed manager m1 after a crash" });
  const ev = JSON.parse((await Bun.file(eventsPath()).text()).trim());
  expect(ev).toMatchObject({ kind: "autopilot.recovered", project: "/work/app", text: "Autopilot recovered: Resumed manager m1 after a crash" });
});

test("recordAutopilot handles a global cleanup with a short detail and never throws", async () => {
  await recordAutopilot("cleaned", null, "tmp");
  expect(readDecisions().items[0]?.reason.length).toBeGreaterThanOrEqual(10);
  expect(JSON.parse((await Bun.file(eventsPath()).text()).trim())).toMatchObject({ kind: "autopilot.cleaned", project: null });
  process.env.CLAUDE_MANAGER_HOME = join(dir, "config.json", "nope"); // unwritable: a file is in the way
  writeConfig("x");
  await expect(recordAutopilot("cleaned", null, "still fine here")).resolves.toBeUndefined();
});

test("the switch renders with its help text, and is disabled read-only", () => {
  const html = (readOnly: boolean) => renderToStaticMarkup(createElement(AutopilotSwitch, { on: true, busy: false, readOnly, onChange: () => {} }));
  expect(html(false)).toContain("Autopilot");
  expect(html(false)).toContain(AUTOPILOT_HELP);
  expect(html(false)).toContain("max-sm:min-h-11");
  expect(html(false)).not.toContain('disabled=""');
  expect(html(true)).toContain('disabled=""');
});
