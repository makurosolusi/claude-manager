import { describe, expect, test } from "bun:test";
import { followHash, type RouteWindow } from "../src/web/lib/hash.route.ts";

// The bare address (and every old address) showed an empty page until a reload: the redirect of the first page runs before the route
// listens (React runs a child's effects before its parent's), so the route took the new address for the one it had already drawn.

/** A window whose address changes the way a browser's does: the hash at once, `hashchange` later (`settle`). */
function fakeWindow(hash: string) {
  const target = new EventTarget();
  let state: unknown = null;
  const loc = { hash };
  let due = 0;
  return {
    win: Object.assign(target, { location: loc, history: { get state() { return state; }, replaceState: (s: unknown) => { state = s; }, back: () => {}, forward: () => {} } }) as unknown as RouteWindow,
    replace: (to: string) => { loc.hash = to; state = null; due++; },
    settle: () => { for (; due > 0; due--) target.dispatchEvent(new Event("hashchange")); },
  };
}

describe("the first page of an address that moves on", () => {
  for (const [from, to] of [["", "#/workspace"], ["#/", "#/workspace"], ["#/policy", "#/settings/protection"], ["#/messages", "#/inbox?show=needs"], ["#/bots", "#/faces"]] as const) {
    test(`${from || "no hash"} draws ${to}`, () => {
      const { win, replace, settle } = fakeWindow(from);
      const drawn: string[] = [from];
      replace(to); // the redirect's effect, before the route's own
      const stop = followHash(from, (h) => drawn.push(h), win);
      settle();
      expect(drawn).toEqual([from, to]); // once, not twice
      stop();
    });
  }

  test("an address that stays is drawn once, and later changes still arrive", () => {
    const { win, replace, settle } = fakeWindow("#/notes");
    const drawn: string[] = [];
    const stop = followHash("#/notes", (h) => drawn.push(h), win);
    settle();
    expect(drawn).toEqual([]);
    replace("#/logs");
    settle();
    expect(drawn).toEqual(["#/logs"]);
    stop();
    replace("#/jobs");
    settle();
    expect(drawn).toEqual(["#/logs"]);
  });
});
