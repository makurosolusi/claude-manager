import { describe, expect, test } from "bun:test";
import { checkBunPin, pinnedBunVersion } from "./test.bun.version.ts";

describe("pinnedBunVersion", () => {
  test("reads bun@X.Y.Z", () => expect(pinnedBunVersion("bun@1.4.5")).toBe("1.4.5"));
  test("null when missing or another manager", () => {
    expect(pinnedBunVersion(undefined)).toBeNull();
    expect(pinnedBunVersion("pnpm@9.0.0")).toBeNull();
  });
});

describe("checkBunPin", () => {
  test("match is ok", () => expect(checkBunPin({ pinned: "1.4.5", running: "1.4.5", allow: false })).toEqual({ ok: true }));
  test("mismatch names both versions", () => {
    const v = checkBunPin({ pinned: "1.4.5", running: "1.4.2", allow: false });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.message).toContain("Bun 1.4.5");
      expect(v.message).toContain("Bun 1.4.2");
      expect(v.message).toContain("CM_ALLOW_BUN_MISMATCH");
    }
  });
  test("escape hatch only warns", () => {
    const v = checkBunPin({ pinned: "1.4.5", running: "1.4.2", allow: true });
    expect(v.ok).toBe(true);
    expect(v.ok && v.warning).toContain("1.4.2");
  });
  test("no pin means no check", () => expect(checkBunPin({ pinned: null, running: "1.4.2", allow: false })).toEqual({ ok: true }));
});
