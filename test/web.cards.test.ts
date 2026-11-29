import { beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import { ApprovalCard } from "../src/web/components/approval.card.tsx";
import { PolicyRequestCard } from "../src/web/components/policy.request.card.tsx";
import { PLAN_IN_CHAT, planMessageId, planOf, questionsOf, riskOf, summarizeInput, SUMMARY_MAX, whoAnswered, worstRisk } from "../src/web/lib/approval.summary.ts";
import type { RequestView } from "../src/server/policy.requests.api.ts";
import { revokeTemporary } from "../src/web/lib/authority.client.ts";
import { resetSession } from "../src/web/lib/api.write.ts";

// The cached /api/session is module state shared by every test file in the process; a read-only one left behind hides the card buttons.
beforeEach(resetSession);

const approval = (over: Partial<Approval> = {}): Approval => ({
  id: "a1", managerId: "m1", requestId: "r1", tool: "Bash", kind: "tool", input: { command: "git status" },
  createdAt: "2026-01-01T00:00:00Z", expiresAt: null, status: "pending", ...over,
});
const names = { d1: "Laptop" };
const card = (a: Approval, extra: object = {}) => renderToStaticMarkup(createElement(ApprovalCard, { approval: a, deviceNames: names, ...extra }));

test("tool card shows the tool, the command, Allow and Deny", () => {
  const html = card(approval());
  expect(html).toContain("Bash");
  expect(html).toContain("git status");
  expect(html).toContain(">Allow<");
  expect(html).toContain(">Deny<");
  expect(html).toContain("min-h-11");
});

test("input is escaped, never rendered as HTML", () => {
  const html = card(approval({ input: { command: "<img src=x onerror=alert(1)><script>boom()</script>" } }));
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<script");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
});

test("question card lists options as buttons and an Other field", () => {
  const html = card(approval({ tool: "AskUserQuestion", kind: "question", input: { questions: [{ question: "Which db?", header: "DB", multiSelect: false, options: [{ label: "SQLite", description: "file" }, { label: "Postgres" }] }] } }));
  expect(html).toContain("Which db?");
  expect(html).toContain("SQLite");
  expect(html).toContain("Postgres");
  expect(html).toContain("Other");
  expect(html).toContain("<input");
  expect(html).not.toContain(">Deny<");
});

test("plan card shows the plan in a pre with Approve plan and Keep planning", () => {
  const html = card(approval({ tool: "ExitPlanMode", kind: "plan", input: { plan: "1. do <b>it</b>" } }));
  expect(html).toMatch(/<pre[^>]*>1\. do &lt;b&gt;it&lt;\/b&gt;<\/pre>/);
  expect(html).toContain(">Approve plan<");
  expect(html).toContain(">Keep planning<");
});

test("plan card for the real ExitPlanMode input {} points at the chat instead of an empty plan", () => {
  const html = card(approval({ tool: "ExitPlanMode", kind: "plan", input: {} }));
  expect(html).toContain("Plan ready — review the plan above in the chat");
  expect(html).not.toContain("(empty plan)");
  expect(html).toContain(">Approve plan<");
});

test("an answered approval collapses to who answered", () => {
  const html = card(approval({ status: "allowed", by: "d1", answeredAt: new Date().toISOString() }));
  expect(html).toContain("Allowed from Laptop");
  expect(html).not.toContain("<button");
  expect(card(approval({ status: "denied", by: "loopback" }))).toContain("Denied from this computer");
});

test("read-only shows no buttons and the CLI hint", () => {
  const html = card(approval(), { readOnly: true });
  expect(html).not.toContain("<button");
  expect(html).toContain("claude-manager run");
});

const request = (over: Partial<RequestView> = {}): RequestView => ({
  id: "p1", createdAt: "2026-01-01T00:00:00Z", source: "manager", managerId: "m1", status: "pending", count: 3,
  changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }], reasons: ["needs ls <b>x</b>"], blocked: { worker: "coder", tool: "Bash" },
  preview: { cells: [{ row: "coder", capability: "shell", before: "ask", after: "allow" }], settings: [], snapshotOnly: true, etag: "e" }, ...over,
});
const pcard = (r: RequestView, extra: object = {}) => renderToStaticMarkup(createElement(PolicyRequestCard, { request: r, deviceNames: names, ...extra }));

test("policy card shows before to after, risk, reasons, blocked count, preview and buttons", () => {
  const html = pcard(request());
  expect(html).toContain("coder.shell: ask → <strong>allow</strong>");
  expect(html).toContain("high risk");
  expect(html).toContain("needs ls &lt;b&gt;x&lt;/b&gt;");
  expect(html).toContain("Blocked 3 times");
  expect(html).toContain("coder · Bash");
  expect(html).toContain("<details");
  expect(html).toContain("Snapshot only");
  expect(html).toContain(">Approve<");
  expect(html).toContain(">Deny<");
});

test("policy card read-only and answered states", () => {
  const ro = pcard(request(), { readOnly: true });
  expect(ro).not.toContain("<button");
  expect(ro).toContain("claude-manager run");
  expect(pcard(request({ status: "approved" }))).toContain("Policy request approved");
});

test("policy card offers Allow for 24 h only when every change is an allow", () => {
  expect(pcard(request())).toContain(">Allow for 24 h<");
  const mixed = request({ changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }, { row: "coder", capability: "web", decision: "deny", before: "ask" }] });
  expect(pcard(mixed)).not.toContain("Allow for 24 h");
  expect(pcard(request({ changes: [{ row: "coder", capability: "web", decision: "ask", before: "allow" }] }))).not.toContain("Allow for 24 h");
});

test("an answered temporary request shows Allowed until and Revoke now while it lasts", () => {
  const live = new Date(Date.now() + 3_600_000).toISOString();
  const temporary = { until: live, from: { "coder.shell": "ask" as const } };
  const html = pcard(request({ status: "approved", answer: "temporary", temporary }));
  expect(html).toContain("Allowed until");
  expect(html).toContain(">Revoke now<");
  expect(pcard(request({ status: "approved", answer: "temporary", temporary: { ...temporary, until: "2020-01-01T00:00:00Z" } }))).not.toContain("Revoke now");
});

test("revokeTemporary deletes only the owner overlays that answer made, never touching the matrix", async () => {
  const until = "2030-01-01T00:00:00.000Z";
  const overlays = [
    { id: "o1", row: "coder", cap: "shell", until, by: "owner" },
    { id: "o2", row: "coder", cap: "web", until, by: "owner" },
    { id: "o3", row: "coder", cap: "shell", until, by: "manager:m1" }, // a manager's grant on the same cell
    { id: "o4", row: "coder", cap: "shell", until: "2030-01-02T00:00:00.000Z", by: "owner" }, // another answer's overlay
    { id: "o5", row: "tester", cap: "shell", until, by: "owner" }, // a cell this answer did not allow
  ];
  const calls: { method: string; url: string }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url });
    if (url === "/api/session") return Response.json({ token: "t" });
    return Response.json(init?.method === "DELETE" ? { revoked: 1 } : { overlays });
  }) as unknown as typeof fetch;
  try {
    await revokeTemporary({ until, from: { "coder.shell": "ask", "coder.web": "deny" } });
  } finally {
    globalThis.fetch = real;
    resetSession(); // the mocked session has no `write`, which reads as read-only to the next card render
  }
  expect(calls[0]).toMatchObject({ method: "GET", url: "/api/authority" });
  expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/api/authority/grants/o1", "/api/authority/grants/o2"]);
  expect(calls.some((c) => c.method === "PATCH")).toBe(false);
});

test("summary helpers", () => {
  expect(summarizeInput({ file_path: "/a/b.ts" })).toBe("/a/b.ts");
  expect(summarizeInput({ command: "x".repeat(SUMMARY_MAX + 50) })).toHaveLength(SUMMARY_MAX + 1);
  expect(summarizeInput({ other: 1 })).toBe("");
  expect(questionsOf({ input: { questions: [{ question: "q", options: [{ label: "a" }, { nope: 1 }] }, 7] } })).toEqual([{ question: "q", multiSelect: false, options: [{ label: "a" }] }]);
  expect(planOf({ input: { plan: 5 } })).toBe(PLAN_IN_CHAT);
  expect(planMessageId([{ id: "u", role: "user" }, { id: "m1", role: "assistant" }, { id: "m2", role: "assistant" }, { id: "n", role: "notice" }])).toBe("m2");
  expect(planMessageId([{ id: "u", role: "user" }])).toBeNull();
  expect(whoAnswered("d1", names)).toBe("Laptop");
  expect(whoAnswered("zz", names)).toBe("zz");
  expect(whoAnswered(undefined, names)).toBe("another device");
  expect(riskOf({ capability: "web", decision: "allow" })).toBe("high");
  expect(riskOf({ capability: "edit", decision: "allow" })).toBe("medium");
  expect(riskOf({ capability: "shell", decision: "deny" })).toBe("low");
  expect(worstRisk([{ capability: "edit", decision: "allow" }, { capability: "push", decision: "allow" }])).toBe("high");
});
