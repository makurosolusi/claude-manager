import { expect, test } from "bun:test";
import { parseConfig } from "../src/config/config.store.ts";
import { NODES_DEFAULTS, nodesSettings } from "../src/nodes/nodes.config.ts";
import { findSetting, SETTINGS } from "../src/control/config.settings.ts";
import { parseSetting } from "../src/control/config.change.ts";

const cfg = (nodes?: unknown) => parseConfig(JSON.stringify(nodes === undefined ? {} : { nodes }), "config.json");

test("defaults when nothing is saved", () => {
  expect(nodesSettings(cfg())).toEqual(NODES_DEFAULTS);
  expect(NODES_DEFAULTS).toEqual({ escalateAfterMin: 30 });
});

test("valid saved values pass through; out-of-range or wrong-type values read as the default", () => {
  expect(nodesSettings(cfg({ escalateAfterMin: 45 }))).toEqual({ escalateAfterMin: 45 });
  expect(nodesSettings(cfg({ escalateAfterMin: 4 }))).toEqual(NODES_DEFAULTS);
  expect(nodesSettings(cfg({ escalateAfterMin: 1441 }))).toEqual(NODES_DEFAULTS);
  expect(nodesSettings(cfg({ escalateAfterMin: "30" }))).toEqual(NODES_DEFAULTS);
});

test("the key is an owner-only setting with the right range and parsing", () => {
  const esc = findSetting("nodes.escalateAfterMin")!;
  expect(findSetting("nodes.messagesPerHour")).toBeUndefined();
  expect(SETTINGS.filter((s) => s.key.startsWith("nodes."))).toHaveLength(1);
  expect(esc.ownerOnly).toBeTruthy();
  expect(esc.default).toBe(30);
  expect(parseSetting(esc, "none")).toBeNull();
  expect(parseSetting(esc, "30")).toBe(30);
  expect(() => parseSetting(esc, "4")).toThrow();
});
