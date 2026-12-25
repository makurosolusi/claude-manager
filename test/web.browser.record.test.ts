import { describe, expect, spyOn, test } from "bun:test";
import { RECORD_CHOICES, RECORD_DEFAULT, openClip, recordPath } from "../src/web/components/browser.record.tsx";
import { RECORD_DEFAULT_SECONDS, RECORD_MAX_SECONDS } from "../src/browser/browser.record.ts";

// The Browser page's Record button: its picker matches the server's limits, and a saved clip is read through the file route.

describe("Record button", () => {
  test("the picker starts at the command's default and offers nothing above the server's maximum", () => {
    expect(RECORD_DEFAULT).toBe(RECORD_DEFAULT_SECONDS);
    expect(RECORD_CHOICES).toContain(RECORD_DEFAULT);
    expect(Math.max(...RECORD_CHOICES)).toBeLessThanOrEqual(RECORD_MAX_SECONDS);
  });
  test("posts to the session's record route", () => {
    expect(recordPath("b-abcdef12-1")).toBe("/api/browser/sessions/b-abcdef12-1/record");
  });
  test("opens the saved file in a tab through the guarded file route; a refusal closes the tab and says why", async () => {
    const asked: string[] = [];
    let status = 200;
    const tab = { opener: {} as object | null, location: { href: "" }, closed: false, close() { this.closed = true; } };
    const before = globalThis.window;
    globalThis.window = { open: () => tab } as unknown as typeof window;
    const fetched = spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
      if (!url.startsWith("/api/files/serve")) return Response.json({});
      expect(tab.opener).toBeNull();
      asked.push(url);
      return new Response("clip", { status });
    }) as unknown as typeof fetch);
    try {
      expect(await openClip("/home/x/a b.webm")).toBeNull();
      expect(asked).toEqual(["/api/files/serve?path=%2Fhome%2Fx%2Fa+b.webm"]);
      expect(tab.location.href).toStartWith("blob:");
      status = 404;
      expect(await openClip("/gone.webm")).toContain("404");
      expect(tab.closed).toBe(true);
    } finally {
      fetched.mockRestore();
      globalThis.window = before;
    }
  });
});
