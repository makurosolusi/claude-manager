import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resetSession } from "../src/web/lib/api.write.ts";
import { loadNeeds } from "../src/web/lib/inbox.conversations.ts";

// T-461 visual QC. Once the Inbox badge never showed: it read the review route with a plain GET, which the server refuses (403 "missing
// or invalid token"), while the page sent the token. The badge must read through the token-carrying client for as long as the route checks it.

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

test("the badge's count is read with the session token the peers routes require", async () => {
  const PEERS = readFileSync(new URL("../src/server/peers.api.ts", import.meta.url), "utf8");
  expect(PEERS).toMatch(/checkRead\(req, session\)/);
  const seen: [string, string | null][] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/api/session")) return Response.json({ token: "page-tok" }); // test-only token
    seen.push([String(url), new Headers(init?.headers).get("X-CM-Token")]);
    return Response.json({ threads: [], items: [] });
  }) as typeof fetch;
  expect(await loadNeeds()).toBe(0);
  expect(seen.map(([url]) => url).sort()).toEqual(["/api/peers/review?state=waiting", "/api/peers/threads"]);
  expect(seen.every(([, token]) => token === "page-tok")).toBe(true);
  const nav = readFileSync(new URL("../src/web/lib/use.nav.live.ts", import.meta.url), "utf8");
  // the hook reads through loadCounts, which loadNeeds is the count of
  expect(nav).toMatch(/loadCounts\(\)[\s\S]*useWaitingMessages[\s\S]*refreshCounts\(/);
});
