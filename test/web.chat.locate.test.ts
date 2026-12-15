import { describe, expect, test } from "bun:test";
import { LOCATE_MAX_PAGES, locateImage, locateParam, parseLocate, type LocateTarget } from "../src/web/lib/chat.locate.ts";

const target: LocateTarget = { kind: "user", uuid: "4b0cf840-1111-4222-8333-44445555aaaa" }; // test-only id

/** A chat whose target shows up once `foundAfter` earlier pages are loaded, and that has `pages` earlier pages in all. */
function fakeChat(foundAfter: number, pages: number) {
  let loaded = 0;
  const calls = { reveal: 0, settle: 0 };
  const deps = { reveal: async () => { calls.reveal++; return loaded >= foundAfter; }, settle: async () => { calls.settle++; } };
  const loadEarlier = async () => { if (loaded >= pages) return false; loaded++; return true; };
  return { deps, loadEarlier, calls, loaded: () => loaded };
}

describe("locate", () => {
  test("the link value round-trips, and junk is no target", () => {
    expect(parseLocate(locateParam(target))).toEqual(target);
    expect(parseLocate("tool:toolu_01")).toEqual({ kind: "tool", uuid: "toolu_01" });
    for (const bad of [null, "", "x:1", "user:", "user"]) expect(parseLocate(bad)).toBeNull();
  });
  test("an image already on the page is shown without loading anything", async () => {
    const c = fakeChat(0, 5);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(true);
    expect(c.loaded()).toBe(0);
  });
  test("loads earlier pages one at a time until the message is there", async () => {
    const c = fakeChat(3, 10);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(true);
    expect(c.loaded()).toBe(3);
    expect(c.calls).toEqual({ reveal: 4, settle: 3 });
  });
  test("stops at the start of the chat", async () => {
    const c = fakeChat(99, 2);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(false);
    expect(c.loaded()).toBe(2);
  });
  test(`gives up after ${LOCATE_MAX_PAGES} pages`, async () => {
    const c = fakeChat(999, 999);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(false);
    expect(c.loaded()).toBe(LOCATE_MAX_PAGES);
  });
});
