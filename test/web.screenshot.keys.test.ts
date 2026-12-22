import { describe, expect, test } from "bun:test";
import { captureNotice } from "../src/web/components/screenshot.button.tsx";
import { canCapture, captureFrame, CAPTURE_DENIED, CAPTURE_UNAVAILABLE } from "../src/web/lib/screenshot.capture.ts";
import { isScreenshotKey } from "../src/web/lib/screenshot.keys.ts";
import { secureHint } from "../src/web/lib/secure.context.ts";

const ev = (o: Record<string, unknown>) => ({ key: "S", metaKey: false, ctrlKey: false, shiftKey: true, altKey: false, target: null, ...o }) as Parameters<typeof isScreenshotKey>[0];

describe("screenshot shortcut", () => {
  test("Cmd+Shift+S on Mac, Ctrl+Shift+S elsewhere", () => {
    expect(isScreenshotKey(ev({ metaKey: true }), "MacIntel")).toBe(true);
    expect(isScreenshotKey(ev({ ctrlKey: true }), "MacIntel")).toBe(false);
    expect(isScreenshotKey(ev({ ctrlKey: true }), "Win32")).toBe(true);
    expect(isScreenshotKey(ev({ metaKey: true }), "Win32")).toBe(false);
    expect(isScreenshotKey(ev({ ctrlKey: true, shiftKey: false }), "Win32")).toBe(false);
  });
  test("is left alone inside Monaco and the terminal", () => {
    const inside = (sel: string) => ({ closest: (s: string) => (s.includes(sel) ? {} : null) });
    expect(isScreenshotKey(ev({ ctrlKey: true, target: inside(".monaco-editor") }), "Win32")).toBe(false);
    expect(isScreenshotKey(ev({ ctrlKey: true, target: inside(".xterm") }), "Win32")).toBe(false);
    expect(isScreenshotKey(ev({ ctrlKey: true, target: inside(".nothing") }), "Win32")).toBe(true);
  });
});

describe("screen capture", () => {
  test("reports unavailable when getDisplayMedia is missing", async () => {
    expect(canCapture({} as never)).toBe(false);
    expect(canCapture(undefined)).toBe(false);
    await expect(captureFrame({} as never)).rejects.toThrow(CAPTURE_UNAVAILABLE);
  });
  test("a denied permission becomes the one-line notice, with the cause kept", async () => {
    const md = { getDisplayMedia: () => Promise.reject(new Error("NotAllowedError")) } as never;
    const err = await captureFrame(md).catch((e: Error) => e);
    expect((err as Error).message).toBe(CAPTURE_DENIED);
    expect(((err as Error).cause as Error).message).toBe("NotAllowedError");
  });
  test("a failed capture on plain http shows the secure-address hint, not a permission denial", () => {
    const env = { isSecureContext: false, location: { hostname: "192.168.1.20", port: "5757" } };
    const line = secureHint("screen", env)!;
    expect(captureNotice(new Error(CAPTURE_DENIED), env)).toBe(line);
    expect(captureNotice(new Error(CAPTURE_UNAVAILABLE), env)).toBe(line);
    expect(captureNotice(new Error(CAPTURE_DENIED), { isSecureContext: true })).toBe(CAPTURE_DENIED);
    expect(captureNotice("odd", { isSecureContext: true })).toBe("odd");
  });
});
