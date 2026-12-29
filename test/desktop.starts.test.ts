import { expect, test } from "bun:test";
import { judge } from "../src/desktop/desktop.gate.ts";
import type { Act, Opens } from "../src/desktop/desktop.types.ts";
import { A, probeOf, target } from "./desktop.rig.ts";

// A right click in Finder and then "Open" or a program in "Open With": what the helper says it opens decides, not the item's own name (task #456).

const SCRIPT: Opens = { kind: "file", app: "install.command", runs: true }, FILE: Opens = { kind: "file" }, NOBODY: Opens = { kind: "other", runs: true };
const ASKS = { ask: "install", name: "install.command" } as const, GO = { go: true } as const;
const inFinder = (item: string, opens?: Opens) =>
  probeOf(item, { app: "Finder", bundleId: "com.apple.finder", title: "Downloads", target: target(item, { role: "AXMenuItem" }), ...(opens ? { opens } : {}) });
const click: Act = { verb: "click", snap: "s", at: { ref: 1 } };
const choose = (...path: string[]): Act => ({ verb: "choose", snap: "s", path });
const verdict = (act: Act, item: string, opens?: Opens) => judge(act, inFinder(item, opens), new Set(), A);

test("Open in the menu of a thing asks only for what runs or nobody can name", () => {
  for (const item of ["Open", "Buka", "Open in New Tab"]) {
    expect([item, verdict(click, item, SCRIPT)]).toEqual([item, ASKS]);
    expect([item, verdict(click, item, NOBODY)]).toEqual([item, { ask: "install", name: item }]);
    expect([item, verdict(click, item, FILE)]).toEqual([item, GO]);
    expect([item, verdict(click, item, { kind: "folder" })]).toEqual([item, GO]);
  }
});

test("a program in Open With asks for a script and not for a text", () => {
  expect(verdict(click, "Terminal", SCRIPT)).toEqual(ASKS);
  expect(verdict(click, "TextEdit", FILE)).toEqual(GO);
  for (const menu of ["Open With", "Always Open With", "Buka Dengan", "Selalu Buka Dengan"]) {
    expect([menu, verdict(choose("File", menu, "Terminal"), "Terminal", SCRIPT)]).toEqual([menu, ASKS]);
    expect([menu, verdict(choose("File", menu, "TextEdit"), "TextEdit", FILE)]).toEqual([menu, GO]);
  }
});

test("an item that opens nothing is not asked about", () => {
  expect(verdict(click, "Get Info")).toEqual(GO);
});
