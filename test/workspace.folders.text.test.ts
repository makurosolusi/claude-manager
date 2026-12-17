import { expect, test } from "bun:test";
import { unavailableText } from "../src/server/workspace.folders.ts";

// The 503 text of the folder picker names only what can happen on the owner's OS (a VPS has no privacy prompts).

test("the macOS text names the privacy prompt; other systems do not mention macOS or privacy", () => {
  expect(unavailableText("darwin")).toContain("privacy prompt waiting in System Settings");
  for (const os of ["linux", "win32"] as const) {
    const text = unavailableText(os);
    expect(text).toContain("folder did not answer");
    expect(text).toContain("disconnected drive");
    expect(text).not.toMatch(/macOS|privacy|System Settings/i);
  }
});

test("the default text follows this machine's OS", () => {
  expect(unavailableText()).toBe(unavailableText(process.platform));
});
