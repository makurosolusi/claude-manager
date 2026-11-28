import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { answerAll, PolicyRequestGroup } from "../src/web/components/policy.request.group.tsx";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { BURST_MS, burstsOf, slotsOf, type Pending } from "../src/web/lib/needs.group.ts";
import type { RequestView } from "../src/server/policy.requests.api.ts";

const at = (s: number) => new Date(Date.parse("2026-01-01T00:00:00Z") + s * 1000).toISOString();
const req = (id: string, sec: number, over: Partial<RequestView> = {}): RequestView => ({
  id, createdAt: at(sec), source: "manager", managerId: "m1", status: "pending", count: 1, reasons: ["r"],
  changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }], ...over,
});
const pol = (id: string, sec: number): Pending => ({ kind: "policy", at: at(sec), request: req(id, sec) });

test("burstsOf splits on a gap above 2 minutes and keeps exactly 2 minutes together", () => {
  const items = [{ at: at(0) }, { at: at(120) }, { at: at(241) }];
  expect(BURST_MS).toBe(120_000);
  expect(burstsOf(items).map((b) => b.length)).toEqual([2, 1]);
  expect(burstsOf([{ at: at(0) }, { at: at(121) }]).map((b) => b.length)).toEqual([1, 1]);
  expect(burstsOf([{ at: at(0) }, { at: at(100) }, { at: at(200) }]).map((b) => b.length)).toEqual([3]); // chained
  expect(burstsOf([{ at: at(100) }, { at: at(0) }])[0]!.map((i) => i.at)).toEqual([at(0), at(100)]); // any input order
  expect(burstsOf([])).toEqual([]);
});

test("slotsOf turns a burst of pending policy requests into one slot at its first member", () => {
  const slots = slotsOf([pol("a", 0), pol("b", 30), pol("c", 600)]);
  expect(slots).toHaveLength(2);
  expect(Array.isArray(slots[0]) && slots[0].map((p) => (p.kind === "policy" ? p.request.id : ""))).toEqual(["a", "b"]);
  expect(slots[1]).toMatchObject({ request: { id: "c" } });
  const gone = slotsOf([pol("a", 0), { ...pol("b", 30), gone: true }]);
  expect(gone).toHaveLength(1); // a card that left the list stays in its burst, so its answered state is not lost
  expect(Array.isArray(gone[0])).toBe(true);
});

test("the group card reads N policy changes from the project and has Approve all, Deny all and each item's buttons", () => {
  const html = renderToStaticMarkup(createElement(PolicyRequestGroup, { requests: [req("a", 0), req("b", 10)], project: "shop", deviceNames: {} }));
  expect(html).toContain("2 policy changes from shop");
  expect(html).toContain(">Approve all<");
  expect(html).toContain(">Deny all<");
  expect(html.match(/>Approve</g)).toHaveLength(2);
  expect(renderToStaticMarkup(createElement(PolicyRequestGroup, { requests: [req("a", 0), req("b", 10)], project: "shop", deviceNames: {}, readOnly: true }))).not.toContain("Approve all");
});

test("answerAll answers each request in order and skips a 409 but stops on another error", async () => {
  const calls: string[] = [];
  await answerAll([req("a", 0), req("b", 1), req("c", 2)], "approve", (async (id: string, d: string) => {
    calls.push(`${id}:${d}`);
    if (id === "b") throw new ManagersApiError("POST", "/x", 409, "already approved");
  }) as never);
  expect(calls).toEqual(["a:approve", "b:approve", "c:approve"]);
  const stopped: string[] = [];
  const run = answerAll([req("a", 0), req("b", 1)], "deny", (async (id: string) => {
    stopped.push(id);
    throw new ManagersApiError("POST", "/x", 500, "boom");
  }) as never);
  await expect(run).rejects.toThrow("boom");
  expect(stopped).toEqual(["a"]);
});
