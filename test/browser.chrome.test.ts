import { describe, expect, test } from "bun:test";
import { chromeCandidates, findChrome, parseChromeVersion } from "../src/browser/browser.chrome.ts";

const MAC = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const MAC_USER = "/Users/x/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; // test-only

describe("chrome discovery", () => {
  test("macOS: system app first, then the user's Applications", () => {
    expect(chromeCandidates({ platform: "darwin", home: "/Users/x" })).toEqual([MAC, MAC_USER]);
  });
  test("macOS: falls back to the user app when the system one is missing", async () => {
    const found = await findChrome({ platform: "darwin", home: "/Users/x", exists: (p) => p === MAC_USER, version: async () => "Google Chrome 131.0.6778.86\n" });
    expect(found).toEqual({ path: MAC_USER, version: "131.0.6778.86", major: 131 });
  });
  test("linux: Bun.which over the four names in order, skipping unknown ones", async () => {
    const seen: string[] = [];
    const which = (n: string) => (seen.push(n), n === "chromium" ? "/usr/bin/chromium" : null);
    const found = await findChrome({ platform: "linux", which, exists: () => true, version: async () => "Chromium 120.0.6099.109 snap" });
    expect(seen).toEqual(["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"]);
    expect(found).toEqual({ path: "/usr/bin/chromium", version: "120.0.6099.109", major: 120 });
  });
  test("none found: null, so the launch runs with stealth off", async () => {
    expect(await findChrome({ platform: "linux", which: () => null })).toBeNull();
    expect(await findChrome({ platform: "darwin", exists: () => false })).toBeNull();
    expect(await findChrome({ platform: "win32" })).toBeNull();
  });
  test("a candidate that cannot report a version is skipped", async () => {
    const calls: string[] = [];
    const found = await findChrome({
      platform: "darwin", home: "/Users/x", exists: () => true,
      version: async (p) => { calls.push(p); if (p === MAC) throw new Error("boom"); return "Google Chrome 130.0.1.2"; },
    });
    expect(calls).toEqual([MAC, MAC_USER]);
    expect(found?.path).toBe(MAC_USER);
  });
  test("parseChromeVersion", () => {
    expect(parseChromeVersion("Google Chrome 131.0.6778.86")).toEqual({ version: "131.0.6778.86", major: 131 });
    expect(parseChromeVersion("no version")).toBeUndefined();
  });
});
