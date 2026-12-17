import { describe, expect, test } from "bun:test";
import { openWhenUp, shareUrl, type OpenDeps } from "../src/web/lib/bind.client.ts";
import { confirmPendingBind } from "../src/web/lib/bind.confirm.ts";

const NEXT = { host: "0.0.0.0", port: 5858 }; // test-only

describe("the old page opens the new address", () => {
  test("shareUrl prefers a LAN address over loopback", () => {
    expect(shareUrl(["http://127.0.0.1:5858", "http://192.168.1.5:5858"])).toBe("http://192.168.1.5:5858");
    expect(shareUrl(["http://127.0.0.1:5858"])).toBe("http://127.0.0.1:5858");
    expect(shareUrl([])).toBeUndefined();
  });

  test("opens the first address that answers, after retrying", async () => {
    let t = 0;
    const calls: string[] = [];
    const opened: string[] = [];
    const d: OpenDeps = { reachable: async (u) => (calls.push(u), calls.length >= 3), sleep: async (ms) => void (t += ms), now: () => t, open: (u) => void opened.push(u) };
    expect(await openWhenUp(["http://a", "http://b"], 30_000, d)).toBe(true);
    expect(opened).toEqual(["http://a"]); // third check: a, b, then a again
  });

  test("gives up after the confirm window when nothing answers", async () => {
    let t = 0;
    const opened: string[] = [];
    const d: OpenDeps = { reachable: async () => false, sleep: async (ms) => void (t += ms), now: () => t, open: (u) => void opened.push(u) };
    expect(await openWhenUp(["http://a"], 5000, d)).toBe(false);
    expect(opened).toEqual([]);
  });
});

describe("the new page confirms by itself", () => {
  const session = { write: true, token: "tok", pendingBind: { nonce: "n1", next: NEXT, deadline: 1 } };

  test("posts the nonce with the page token", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    await confirmPendingBind(session, (async (url: string, init: RequestInit) => (seen.push({ url, init }), new Response("{}"))) as unknown as typeof fetch);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("/api/dashboard/rebind/confirm");
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ nonce: "n1" });
    expect((seen[0]!.init.headers as Record<string, string>)["X-CM-Token"]).toBe("tok");
  });

  test("sends nothing when no change is waiting", async () => {
    let sent = 0;
    await confirmPendingBind({ write: true, token: "tok", pendingBind: null }, (async () => (sent++, new Response("{}"))) as unknown as typeof fetch);
    expect(sent).toBe(0);
  });
});
