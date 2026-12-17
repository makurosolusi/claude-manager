import { expect, test } from "bun:test";
import { cwdUnavailableText } from "../src/host/manager.spawn.ts";
import { homedir } from "node:os";
import { deniedText, listFolders } from "../src/server/workspace.folders.ts";
import { DEFAULT_PARENT, defaultParentFor, hasLastParent, readLastParent } from "../src/web/lib/workspace.folders.ts";

// A Linux server has no ~/Documents and no macOS privacy pane: defaults and error texts follow the real machine.

const NO_MAC = /macOS|privacy|System Settings/i;

test("the permission-denied text points at System Settings only on macOS", () => {
  expect(deniedText("/x", "darwin")).toContain("System Settings › Privacy & Security");
  for (const os of ["linux", "win32"] as const) expect(deniedText("/x", os)).toBe("/x: permission denied");
});

test("the manager cwd refusal mentions a privacy prompt only on macOS", () => {
  expect(cwdUnavailableText("/x", "darwin")).toContain("macOS privacy prompt");
  for (const os of ["linux", "win32"] as const) {
    expect(cwdUnavailableText("/x", os)).not.toMatch(NO_MAC);
    expect(cwdUnavailableText("/x", os)).toContain("did not answer");
  }
});

// The /home bug class: a plain Linux home must list, never "unavailable".
test.skipIf(process.platform !== "linux")("the folder picker lists the real home on Linux", async () => {
  const listing = await listFolders(homedir(), false);
  expect(listing.entries.some((e) => e.unavailable)).toBe(false);
  expect(listing.places[0]?.name).toBe("Home");
});

test("New project starts in ~/Documents when the home has it, else in ~", () => {
  expect(defaultParentFor([{ name: "Home" }, { name: "Documents" }, { name: "code" }])).toBe(DEFAULT_PARENT);
  expect(defaultParentFor([{ name: "Home" }, { name: "code" }])).toBe("~");
  expect(defaultParentFor([])).toBe("~");
});

test("a remembered parent wins and is detected", () => {
  const some = { getItem: () => "~/code" };
  const none = { getItem: () => null };
  expect(hasLastParent(some)).toBe(true);
  expect(hasLastParent(none)).toBe(false);
  expect(readLastParent(none, "~")).toBe("~");
  expect(readLastParent(some, "~")).toBe("~/code");
});
