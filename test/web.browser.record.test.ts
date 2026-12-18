import { describe, expect, test } from "bun:test";
import { RECORD_CHOICES, RECORD_DEFAULT, clipHref, recordPath } from "../src/web/components/browser.record.tsx";
import { RECORD_DEFAULT_SECONDS, RECORD_MAX_SECONDS } from "../src/browser/browser.record.ts";

// The Browser page's Record button: its picker matches the server's limits, and the link points at the file route.

describe("Record button", () => {
  test("the picker starts at the command's default and offers nothing above the server's maximum", () => {
    expect(RECORD_DEFAULT).toBe(RECORD_DEFAULT_SECONDS);
    expect(RECORD_CHOICES).toContain(RECORD_DEFAULT);
    expect(Math.max(...RECORD_CHOICES)).toBeLessThanOrEqual(RECORD_MAX_SECONDS);
  });
  test("posts to the session's record route and links the saved file through the file route", () => {
    expect(recordPath("b-abcdef12-1")).toBe("/api/browser/sessions/b-abcdef12-1/record");
    expect(clipHref("/home/x/.claude-manager/browser/shots/a b.webm")).toBe("/api/files/serve?path=%2Fhome%2Fx%2F.claude-manager%2Fbrowser%2Fshots%2Fa+b.webm");
  });
});
