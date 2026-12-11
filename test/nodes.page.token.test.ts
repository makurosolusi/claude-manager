import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { fetchNodeReports, fetchNodes, fetchNodeStatus } from "../src/web/lib/nodes.client.ts";

// Regression: /api/nodes reads are guarded by checkRead (X-CM-Token); the page once read them with a bare fetch and got 403.
const realFetch = globalThis.fetch;
let seen: { url: string; token: string | null }[] = [];
beforeEach(() => {
  resetSession();
  seen = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/session") return Response.json({ token: "tok-1" });
    seen.push({ url: u, token: new Headers(init?.headers).get("X-CM-Token") });
    return Response.json({ nodes: [], reports: [], total: 0 });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

test("the nodes list, status and reports reads all send the page token", async () => {
  await fetchNodes();
  await fetchNodeStatus("a b");
  await fetchNodeReports("a b");
  expect(seen).toEqual([
    { url: "/api/nodes", token: "tok-1" },
    { url: "/api/nodes/a%20b/status", token: "tok-1" },
    { url: "/api/nodes/a%20b/reports", token: "tok-1" },
  ]);
});
