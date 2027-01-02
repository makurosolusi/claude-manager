import { describe, expect, test } from "bun:test";
import { macPart } from "../src/machine/mac.parts.ts";

describe("macPart", () => {
  test("a known program in a system folder is a part of macOS", () => {
    expect([
      "/System/Library/CoreServices/RemoteManagement/ScreensharingAgent.bundle/Contents/MacOS/ScreensharingAgent",
      "/System/Library/CoreServices/SSMenuAgent.app/Contents/MacOS/SSMenuAgent",
      "/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer",
      "/System/Library/Frameworks/CoreServices.framework/Support/mds_stores",
      "/System/Library/PrivateFrameworks/MediaAnalysis.framework/Versions/A/mediaanalysisd",
      "/usr/libexec/mobileassetd",
      "/usr/sbin/cloudd",
      "/System/Library/CoreServices/backupd.bundle/Contents/Resources/backupd-helper",
      "/usr/libexec/syspolicyd",
      "/System/Library/CoreServices/XProtect.app/Contents/MacOS/XProtectRemediatorAdload",
    ].map(macPart)).toEqual(["screen-sharing", "screen-sharing", "display", "spotlight", "photos", "updates", "icloud", "backup", "security", "security"]);
  });

  test("the same name elsewhere, a longer name, an unknown program and nothing are not", () => {
    for (const path of ["/Applications/WindowServer.app/Contents/MacOS/WindowServer", "/opt/homebrew/bin/bird", "/usr/libexec/foo", "/usr/libexec/mds_other", "WindowServer", ""]) {
      expect(macPart(path)).toBeNull();
    }
  });
});
