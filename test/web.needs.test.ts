import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import type { RequestView } from "../src/server/policy.requests.api.ts";
import { historyRows } from "../src/web/components/needs.history.tsx";
import { NeedsView } from "../src/web/components/needs.view.tsx";
import { groupPending, managerLabel } from "../src/web/lib/needs.group.ts";
import { countNeedsYou } from "../src/web/lib/use.managers.ts";

const ap = (id: string, managerId: string, createdAt: string, status: Approval["status"] = "pending"): Approval => ({
  id, managerId, requestId: id, tool: "Bash", kind: "tool", input: { command: `run ${id}` }, createdAt, expiresAt: null, status,
});
const rq = (id: string, createdAt: string, managerId?: string, status: RequestView["status"] = "pending"): RequestView => ({
  id, createdAt, source: "manager", status, count: 1, reasons: [`why ${id}`], changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }],
  ...(managerId ? { managerId } : {}),
});

const approvals = [ap("a2", "m2", "2026-01-01T00:05:00Z"), ap("a1", "m1", "2026-01-01T00:01:00Z"), ap("a3", "m1", "2026-01-01T00:09:00Z"), ap("done", "m1", "2026-01-01T00:00:00Z", "allowed")];
const requests = [rq("p1", "2026-01-01T00:02:00Z"), rq("p2", "2026-01-01T00:03:00Z", "m2"), rq("old", "2026-01-01T00:00:00Z", "m1", "approved")];

test("count is pending approvals plus pending policy requests", () => {
  expect(countNeedsYou({ approvals, requests })).toBe(5);
  expect(countNeedsYou({ approvals: [], requests: [] })).toBe(0);
  expect(countNeedsYou({ approvals: [ap("x", "m", "2026-01-01T00:00:00Z", "denied")], requests: [rq("y", "2026-01-01T00:00:00Z", "m", "expired")] })).toBe(0);
});

test("groups per manager, oldest first, manager-less requests last", () => {
  const groups = groupPending(approvals, requests);
  expect(groups.map((g) => g.managerId)).toEqual(["m1", "m2", null]);
  expect(groups[0]!.items.map((i) => (i.kind === "approval" ? i.approval.id : i.request.id))).toEqual(["a1", "a3"]);
  expect(groups[1]!.items.map((i) => (i.kind === "approval" ? i.approval.id : i.request.id))).toEqual(["p2", "a2"]);
});

test("an item that stops being pending stays as a gone line; its card collapses", () => {
  const before = groupPending(approvals, requests).flatMap((g) => g.items);
  const after = groupPending(approvals.filter((a) => a.id !== "a1"), requests, before);
  const gone = after.flatMap((g) => g.items).filter((i) => i.gone);
  expect(gone.map((i) => (i.kind === "approval" ? i.approval.id : i.request.id))).toEqual(["a1"]);
  const html = renderToStaticMarkup(createElement(NeedsView, { groups: after, cwds: {}, deviceNames: {} }));
  expect(html).toContain("No longer waiting");
  expect(html.match(/>Allow</g)).toHaveLength(2);
});

test("manager label uses the project folder and a short id", () => {
  expect(managerLabel("0123456789abcdef", "/Users/x/proj")).toBe("proj · 01234567");
  expect(managerLabel("0123456789abcdef")).toBe("01234567");
});

test("the view renders one section per manager with cards and an Open link", () => {
  const html = renderToStaticMarkup(createElement(NeedsView, { groups: groupPending(approvals, requests), cwds: { m1: "/w/alpha" }, deviceNames: {} }));
  expect(html).toContain("alpha · m1");
  expect(html).toContain("Policy requests");
  expect(html).toContain('href="#/managers/m1"');
  expect(html.match(/>Allow</g)).toHaveLength(3);
  expect(html.match(/>Approve</g)).toHaveLength(2);
  expect(html.indexOf("run a1")).toBeLessThan(html.indexOf("run a3"));
});

test("empty view says nothing is waiting", () => {
  expect(renderToStaticMarkup(createElement(NeedsView, { groups: [], cwds: {}, deviceNames: {} }))).toContain("Nothing is waiting for you.");
});

test("history lists answered items newest first", () => {
  const answered = [{ ...ap("h1", "m1", "2026-01-01T00:00:00Z", "denied"), by: "d1", answeredAt: "2026-01-01T00:10:00Z" }];
  const rows = historyRows(answered, [{ ...rq("late", "2026-01-01T00:00:00Z", "m1", "approved"), answeredAt: "2026-01-01T00:20:00Z" }, ...requests], { d1: "Laptop" });
  expect(rows.map((r) => r.id)).toEqual(["late", "h1", "old"]);
  expect(rows[1]!.text).toBe("Bash denied by Laptop");
  expect(rows[2]!.at).toBeUndefined(); // "old" has no answeredAt: sorts last
  expect(rows[0]!.text).toContain("coder.shell → allow");
});
