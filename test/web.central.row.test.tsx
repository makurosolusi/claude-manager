import { afterEach, expect, test } from "bun:test";
import { CENTRAL_API, centralHref, centralOf, ensureCentral } from "../src/web/lib/central.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";

const rec = (id: string, over: Partial<ManagerRecord> = {}) => ({ id, cwd: `/p/${id}`, projectKey: id, status: "idle", ...over }) as ManagerRecord;
const CENTRAL = rec("c1", { central: true, agent: "central" });
const LIST = [rec("m1"), CENTRAL, rec("m2")];

test("centralOf finds the flagged record, or none", () => {
  expect(centralOf(LIST)?.id).toBe("c1");
  expect(centralOf([rec("m1")])).toBeUndefined();
});

test("Central's link is its own page, with the chat when known", () => {
  expect(centralHref("c1")).toBe("#/central?chat=c1");
  expect(centralHref()).toBe("#/central");
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test("ensureCentral posts to /api/central and answers the record", async () => {
  const calls: { url: string; method?: string }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method });
    return Response.json(CENTRAL);
  }) as typeof fetch;
  expect((await ensureCentral()).id).toBe("c1");
  expect(calls.filter((c) => c.url === CENTRAL_API)).toEqual([{ url: CENTRAL_API, method: "POST" }]);
});
