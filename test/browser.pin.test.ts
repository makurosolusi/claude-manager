import { describe, expect, test } from "bun:test";
import { AGENT_BROWSER_PIN, pinnedAsset, pinnedUrl, platformKey } from "../src/browser/browser.pin.ts";
import { PROFILE_NAME_RE, profileDir, sessionId } from "../src/browser/browser.paths.ts";

const KEYS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "linux-musl-x64", "linux-musl-arm64"];

describe("pin", () => {
  test("every platform has a 64-hex sha256 and a matching asset name", () => {
    expect(Object.keys(AGENT_BROWSER_PIN.assets).sort()).toEqual([...KEYS].sort());
    for (const key of KEYS) {
      const a = pinnedAsset(key)!;
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.name).toBe(`agent-browser-${key}`);
    }
  });
  test("digests are distinct", () => {
    const all = KEYS.map((k) => pinnedAsset(k)!.sha256);
    expect(new Set(all).size).toBe(KEYS.length);
  });
  test("platformKey maps os, arch and libc; none for unpinned platforms", () => {
    expect(platformKey("darwin", "arm64")).toBe("darwin-arm64");
    expect(platformKey("linux", "x64", false)).toBe("linux-x64");
    expect(platformKey("linux", "arm64", true)).toBe("linux-musl-arm64");
    expect(platformKey("win32", "x64")).toBeUndefined();
    expect(platformKey("linux", "ia32", false)).toBeUndefined();
  });
  test("pinnedUrl points at the pinned release tag", () => {
    expect(pinnedUrl("agent-browser-darwin-arm64")).toBe(`https://github.com/vercel-labs/agent-browser/releases/download/v${AGENT_BROWSER_PIN.version}/agent-browser-darwin-arm64`);
  });
});

describe("paths", () => {
  test("session id uses the first 8 caller chars, or a random part for a null caller", () => {
    expect(sessionId("ABCDEF123456", 2)).toBe("b-abcdef12-2");
    expect(sessionId(null, 1, () => "wxyz")).toBe("b-wxyz-1");
    expect(sessionId("", 3, () => "q1q1")).toBe("b-q1q1-3");
    expect(sessionId(null, 1)).toMatch(/^b-[a-z0-9]{4}-1$/);
  });
  test("profile names are validated and cannot escape the profiles dir", () => {
    expect(PROFILE_NAME_RE.test("admin")).toBe(true);
    expect(PROFILE_NAME_RE.test("a".repeat(33))).toBe(false);
    expect(() => profileDir("../x")).toThrow("invalid profile name");
    expect(() => profileDir("-x")).toThrow("invalid profile name");
    expect(profileDir("admin")).toMatch(/browser\/profiles\/admin$/);
  });
});
