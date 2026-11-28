import { afterEach, describe, expect, test } from "bun:test";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import {
  compressPaths, countCovered, covers, firstOf, hiddenDoneText, hiddenFailure, hiddenVia, hideImpact, saveHidden, unhideEntries, viaLabel,
} from "../src/web/lib/projects.hidden.ts";

const HOME = "/Users/me"; // test-only
const orig = globalThis.fetch;
afterEach(() => { globalThis.fetch = orig; resetSession(); });

interface Call { url: string; init: RequestInit }
function mockFetch(reply: (url: string) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => { calls.push({ url, init }); return reply(url); }) as unknown as typeof fetch;
  return calls;
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

describe("saveHidden", () => {
  test("sends PUT with If-Match, the session token and the patch body", async () => {
    const calls = mockFetch((u) => (u === "/api/session" ? json({ write: true, token: "tok" }) : json({ hidden: ["/a"], etag: "e2", invalid: [] })));
    const r = await saveHidden({ add: ["/a"] }, "e1");
    expect(r).toEqual({ hidden: ["/a"], etag: "e2", invalid: [] });
    const put = calls.find((c) => c.url === "/api/projects/hidden")!;
    expect(put.init.method).toBe("PUT");
    const h = put.init.headers as Record<string, string>;
    expect(h["If-Match"]).toBe("e1");
    expect(h["X-CM-Token"]).toBe("tok");
    expect(put.init.body).toBe(JSON.stringify({ add: ["/a"] }));
  });
  test("412 asks for Reload; 400 and 403 show the server message", async () => {
    mockFetch((u) => (u === "/api/session" ? json({ write: true, token: "t" }) : json({ error: "etag mismatch" }, 412)));
    const err = await saveHidden({ remove: ["/a"] }, "old").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiWriteError);
    expect(hiddenFailure(err).reload).toBe(true);
    expect(hiddenFailure(new ApiWriteError("PUT", "/api/projects/hidden", 400, "path must be absolute"))).toEqual({ text: "path must be absolute", reload: false });
    expect(hiddenFailure(new ApiWriteError("PUT", "/api/projects/hidden", 403, "read-only")).text).toBe("read-only");
  });
});

describe("hidden mapping", () => {
  const entries = [`${HOME}/Documents/old`, `${HOME}/w/x`];
  test("an entry covers itself and everything below, not siblings with the same prefix", () => {
    expect(covers(`${HOME}/w`, `${HOME}/w/a`)).toBe(true);
    expect(covers(`${HOME}/w`, `${HOME}/web`)).toBe(false);
  });
  test("compression drops children of a listed folder and duplicates", () => {
    expect(compressPaths([`${HOME}/w/a`, `${HOME}/w`, `${HOME}/w/b/c`, `${HOME}/web`, `${HOME}/w`])).toEqual([`${HOME}/w`, `${HOME}/web`]);
  });
  test("hidden via an ancestor, and unhide removes that ancestor entry", () => {
    const p = `${HOME}/Documents/old/api`;
    expect(hiddenVia(p, entries)).toBe(`${HOME}/Documents/old`);
    expect(viaLabel(hiddenVia(p, entries)!, HOME)).toBe("Hidden via ~/Documents/old"); // no trailing slash
    expect(hiddenVia(`${HOME}/w/x`, entries)).toBeNull(); // hidden by its own entry
    expect(unhideEntries([p, `${HOME}/Documents/old/web`, `${HOME}/w/x`], entries)).toEqual([`${HOME}/Documents/old`, `${HOME}/w/x`]);
  });
  test("hiding $HOME drags every other project along and is flagged broad", () => {
    const loaded = [HOME, `${HOME}/w/a`, `${HOME}/w/b`, "/srv/x"];
    const r = hideImpact(loaded, [HOME], new Set([HOME]), HOME);
    expect(r).toEqual({ extras: [`${HOME}/w/a`, `${HOME}/w/b`], via: [HOME], broad: HOME });
  });
  test("a parent project selected alone covers its unselected children; selecting all of them leaves no extras", () => {
    const loaded = [`${HOME}/w`, `${HOME}/w/a`, `${HOME}/z`];
    expect(hideImpact(loaded, [`${HOME}/w`], new Set([`${HOME}/w`]), HOME)).toEqual({ extras: [`${HOME}/w/a`], via: [`${HOME}/w`], broad: null });
    expect(hideImpact(loaded, [`${HOME}/w`], new Set([`${HOME}/w`, `${HOME}/w/a`]), HOME).extras).toEqual([]);
  });
  test("firstOf lists five then counts the rest", () => {
    expect(firstOf(["a", "b"], 5)).toBe("a, b");
    expect(firstOf(["a", "b", "c", "d", "e", "f", "g"], 5)).toBe("a, b, c, d, e and 2 more");
  });
  test("counts and notice text", () => {
    expect(countCovered([`${HOME}/w/a`, `${HOME}/w/b`, `${HOME}/z`], [`${HOME}/w`])).toBe(2);
    expect([hiddenDoneText("add", 3), hiddenDoneText("remove", 1)]).toEqual(["Hid 3 projects.", "Unhid 1 project."]);
  });
});
