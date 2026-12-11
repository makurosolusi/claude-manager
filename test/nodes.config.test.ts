import { expect, test } from "bun:test";
import { parseConfig } from "../src/config/config.store.ts";
import { NODES_DEFAULTS, nodesSettings } from "../src/nodes/nodes.config.ts";
import { findSetting, SETTINGS } from "../src/control/config.settings.ts";
import { parseSetting } from "../src/control/config.change.ts";

const cfg = (nodes?: unknown) => parseConfig(JSON.stringify(nodes === undefined ? {} : { nodes }), "config.json");

test("defaults when nothing is saved", () => {
  expect(nodesSettings(cfg())).toEqual(NODES_DEFAULTS);
  expect(NODES_DEFAULTS).toEqual({ escalateAfterMin: null, messagesPerHour: 6 });
});

test("valid saved values pass through; out-of-range or wrong-type values read as the default", () => {
  expect(nodesSettings(cfg({ escalateAfterMin: 30, messagesPerHour: 10 }))).toEqual({ escalateAfterMin: 30, messagesPerHour: 10 });
  expect(nodesSettings(cfg({ escalateAfterMin: 4, messagesPerHour: 61 }))).toEqual(NODES_DEFAULTS);
  expect(nodesSettings(cfg({ escalateAfterMin: 1441, messagesPerHour: 1.5 }))).toEqual(NODES_DEFAULTS);
  expect(nodesSettings(cfg({ escalateAfterMin: "30", messagesPerHour: null }))).toEqual(NODES_DEFAULTS);
});

test("both keys are owner-only settings with the right range and parsing", () => {
  const esc = findSetting("nodes.escalateAfterMin")!;
  const per = findSetting("nodes.messagesPerHour")!;
  expect(SETTINGS.filter((s) => s.key.startsWith("nodes."))).toHaveLength(2);
  expect([esc.ownerOnly, per.ownerOnly].every(Boolean)).toBe(true);
  expect(parseSetting(esc, "none")).toBeNull();
  expect(parseSetting(esc, "30")).toBe(30);
  expect(() => parseSetting(esc, "4")).toThrow();
  expect(() => parseSetting(per, "0")).toThrow();
  expect(per.get(cfg({ messagesPerHour: 9 }))).toBe(9);
});
