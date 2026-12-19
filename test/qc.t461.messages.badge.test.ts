import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// T-461 visual QC. Repro: seed one waiting row in peers.db `review`, open #/messages: the Review tab says "1" and lists the item, but
// the sidebar's Messages entry never shows "1 waiting". In the browser, `fetch('/api/peers/review?state=waiting')` without the
// X-CM-Token header is 403 "missing or invalid token"; with the header it is 200 with the item. The sidebar reads it through
// `useApi` (plain GET, no token) in src/web/lib/use.nav.live.ts (useWaitingMessages), while the page uses `apiJson`
// (src/web/lib/messages.client.ts fetchReview), which sends the token. Fix: read the count through the token-carrying client
// (or make the count route a plain read).

const NAV = readFileSync(new URL("../src/web/lib/use.nav.live.ts", import.meta.url), "utf8");
const GUARD = readFileSync(new URL("../src/server/write.guard.ts", import.meta.url), "utf8");

describe("Sidebar Messages badge", () => {
  test("the waiting count is read with the session token the review route requires", () => {
    const fn = NAV.slice(NAV.indexOf("export function useWaitingMessages"), NAV.indexOf("/** Live counts for the sidebar"));
    const plainUseApi = /useApi<[^>]*>\(WAITING_REVIEW/.test(fn);
    const PEERS = readFileSync(new URL("../src/server/peers.api.ts", import.meta.url), "utf8");
    const guarded = /export function checkRead/.test(GUARD) && /checkRead\(req, session\)/.test(PEERS);
    // Either the client must not use the token-less hook for this route, or the server must not guard it. Today: token-less + guarded.
    expect(plainUseApi && guarded).toBe(false);
  });
});
