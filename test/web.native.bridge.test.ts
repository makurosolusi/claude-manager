import { afterEach, describe, expect, test } from "bun:test";
import { hasNativeBridge, openFolder, rootForOpened } from "../src/web/lib/native.bridge.ts";

const g = globalThis as { webkit?: unknown };
const install = (postMessage: (m: unknown) => Promise<unknown>) => { g.webkit = { messageHandlers: { cmWorkspace: { postMessage } } }; };
afterEach(() => { delete g.webkit; });

describe("native bridge", () => {
  test("without webkit: no bridge and a failed reply", async () => {
    expect(hasNativeBridge()).toBe(false);
    const r = await openFolder();
    expect(r).toMatchObject({ ok: false, reason: "failed" });
  });

  test("sends only the openFolder type and maps replies", async () => {
    const sent: unknown[] = [];
    install(async (m) => (sent.push(m), { ok: true, openedAt: "2026-12-03T00:00:00.000Z" }));
    expect(hasNativeBridge()).toBe(true);
    expect(await openFolder()).toEqual({ ok: true, openedAt: "2026-12-03T00:00:00.000Z" });
    expect(sent).toEqual([{ type: "openFolder" }]);
    install(async () => ({ ok: false, reason: "cancelled" }));
    expect(await openFolder()).toMatchObject({ ok: false, reason: "cancelled" });
    install(async () => ({ ok: false, reason: "refused", message: "not a folder" }));
    expect(await openFolder()).toEqual({ ok: false, reason: "refused", message: "not a folder" });
  });

  test("a rejected or malformed reply is a failed reply, never a throw", async () => {
    install(async () => { throw new Error("boom"); });
    expect(await openFolder()).toMatchObject({ ok: false, reason: "failed", message: expect.stringContaining("boom") });
    install(async () => ({ ok: false, reason: "weird" }));
    expect(await openFolder()).toMatchObject({ ok: false, reason: "failed" });
  });

  test("rootForOpened finds the root by its openedAt", () => {
    const roots = [{ id: "/a", name: "a", path_display: "/a" }, { id: "/b", name: "b", path_display: "/b", openedAt: "T" }];
    expect(rootForOpened(roots, "T")?.id).toBe("/b");
    expect(rootForOpened(roots, "X")).toBeUndefined();
  });
});
