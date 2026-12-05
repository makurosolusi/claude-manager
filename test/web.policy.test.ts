import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CAPABILITIES } from "../src/policy/policy.presets.ts";
import type { Capability, Decision } from "../src/policy/policy.types.ts";
import type { PolicyResponse, PolicyRow } from "../src/server/policy.types.ts";
import { HandSetCells } from "../src/web/components/agent.permissions.tsx";
import { ProtectionCard } from "../src/web/components/protection.card.tsx";
import { NO_CELLS, ProtectionCells } from "../src/web/components/protection.cells.tsx";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import { markSeen, seenAt } from "../src/web/lib/notices.unread.ts";
import { rowForAgent } from "../src/web/lib/policy.use.ts";
import { policyFailure, savePolicy } from "../src/web/lib/policy.write.ts";
import { handSet, modeSaved, noticeText, PROTECT_TEXT, withCell } from "../src/web/lib/protection.text.ts";
import { UndoNotice } from "../src/web/pages/policy.page.tsx";
import { managerPersona } from "../src/web/lib/bot.persona.ts";

const row = (name: string, kind: PolicyRow["kind"], set: Partial<Record<Capability, Decision>> = {}): PolicyRow => ({
  row: name, kind, cells: Object.fromEntries(CAPABILITIES.map((c) => [c, { decision: set[c] ?? "default", source: set[c] ? "override" : "preset" }])) as PolicyRow["cells"],
});
const policy = (over: Partial<PolicyResponse> = {}): PolicyResponse =>
  ({ protect: "off", config: { enabled: true, protect: "off", scope: "user", overrides: { coder: { push: "deny" } } }, rows: [row("main", "main"), row("coder", "preset", { push: "deny" }), row("unknown", "unknown")], can_apply: true, sleep: null, etag: "e1", ...over });
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replaceAll("&#x27;", "'");
const noop = () => {};

describe("Protection card", () => {
  const card = (over: Partial<PolicyResponse> = {}, writable = true) => html(createElement(ProtectionCard, { policy: policy(over), writable, busy: false, onChange: noop }));
  test("three choices, one sentence each, the stored one checked, 44 px", () => {
    const out = card();
    expect(out.match(/type="radio"/g)).toHaveLength(3);
    for (const [title, text] of Object.values(PROTECT_TEXT)) {
      expect(out).toContain(title);
      expect(out).toContain(text);
      expect(text.match(/\.(?: |$)/g)).toHaveLength(1);
    }
    expect(out.match(/checked=""/g)).toHaveLength(1);
    expect(out.match(/<label class="flex min-h-11/g)).toHaveLength(3);
    expect(out).not.toMatch(/disabled=""|<button/);
  });
  test("read-only and a source run can't change it; only the source run says why", () => {
    expect(card({}, false).match(/disabled=""/g)).toHaveLength(3);
    expect(card({}, false)).not.toContain("installed binary");
    expect(card({ can_apply: false })).toContain("Needs the installed binary");
  });
  test("Undo shows while it may, and not after it was used", () => {
    const undo = (canUndo: boolean) => html(createElement(UndoNotice, { text: modeSaved("ask", false), canUndo, busy: false, onUndo: noop, onClose: noop }));
    expect(undo(true)).toContain("Done · Protection: Ask me");
    expect(undo(true)).toContain(">Undo</button>");
    expect(undo(false)).not.toContain(">Undo<");
  });
});

describe("cells set by hand", () => {
  const cells = (over: Partial<PolicyResponse> = {}, writable = true) => html(createElement(ProtectionCells, { policy: policy(over), writable, busy: false, onSave: noop }));
  test("only those are listed, each with Remove, plus Add and Reset all", () => {
    expect(handSet(policy().rows)).toEqual([{ row: "coder", cap: "push", decision: "deny" }]);
    const out = cells();
    expect(out).toContain("coder · Push and publish: ");
    for (const b of ["Remove", "Add", "Reset all"]) expect(out).toContain(`>${b}</button>`);
    expect(cells({ rows: [row("main", "main")] })).toContain(NO_CELLS);
    expect(cells({}, false)).not.toContain("<button");
  });
  test("withCell sets one, removes one, and drops an empty agent", () => {
    expect(withCell({ coder: { push: "deny" } }, "coder", "web", "ask")).toEqual({ coder: { push: "deny", web: "ask" } });
    expect(withCell({ coder: { push: "deny" }, main: { git: "ask" } }, "coder", "push", null)).toEqual({ main: { git: "ask" } });
    expect(withCell({}, "coder", "push", null)).toEqual({});
  });
  test("an agent page shows them, and nothing at all without any", () => {
    const panel = (r: PolicyRow | undefined, agent = "coder") => html(createElement(HandSetCells, { row: r, agent }));
    expect(panel(policy().rows[1])).toContain("Push and publish: Block");
    expect(panel(row("coder", "preset"))).toBe("");
    expect(panel(undefined)).toBe("");
    expect(panel(row("unknown", "unknown", { web: "ask" }), "theirs")).toContain("every agent without its own choices");
  });
  test("rowForAgent: named row, unknown for externals and unlisted roles", () => {
    const { rows } = policy();
    expect(rowForAgent(rows, { name: "coder", kind: "preset" })?.row).toBe("coder");
    for (const a of [{ name: "coder", kind: "external" }, { name: "ghost", kind: "custom" }, { name: "unknown", kind: "custom" }] as const) expect(rowForAgent(rows, a)?.kind).toBe("unknown");
    expect(rowForAgent(undefined, { name: "coder", kind: "preset" })).toBeUndefined();
  });
});

describe("What happened", () => {
  const n = (role: string, decision: string, cap: string | null, rule: string) => noticeText({ role, decision, cap, rule });
  test("every kind of row is a plain sentence", () => {
    expect(n("coder", "notice", "push", "notice:push")).toBe("Cody pushed or published");
    expect(n("main", "notice", "delete", "notice:delete")).toBe("Your session deleted a folder");
    expect(n("unknown", "notice", "secrets", "notice:secrets")).toBe("An agent used a secret file");
    expect(n("manager", "allow", null, "manager-change:config.dashboardHost")).toBe("A manager changed the setting dashboardHost");
    expect(n("manager", "error", null, "manager-change:agents.delete")).toBe("A manager could not delete an agent");
    expect(n("manager", "allow", null, "manager-change:brain.merge")).toBe("A manager made a change (brain)");
    const by = (agent: string) => noticeText({ role: "manager", decision: "allow", cap: null, rule: "manager-change:managers.start", detail: { agent } });
    expect(by("frontend-manager")).toBe(`${managerPersona("frontend").nickname} (frontend manager) started a manager`);
    expect(by("manager")).toBe("Max (Default manager) started a manager");
    expect(n("main", "notice", null, "notice:two-writers")).toContain("opened twice");
    expect(n("coder", "ask", "push", "protect:push")).toBe("Cody asked you to push");
    expect(n("coder", "deny", "push", "to-manager:protect:push")).toBe("Cody was sent to its manager to push");
    expect(n("coder", "deny", "web", "role:coder.web")).toBe("Cody was not allowed to use the web");
    expect(n("coder", "allow", "push", "order-worker:push")).toBe("Cody was allowed to push by your order");
    expect(n("unknown", "deny", null, "worker:drain")).toBe("An agent was stopped, as you asked");
  });
  test("a first look counts the last day; looking moves the mark forward, never back", () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    expect(seenAt(now)).toBe("2026-11-29T12:00:00.000Z");
    markSeen("2026-11-30T11:00:00.000Z");
    markSeen("2026-11-30T10:00:00.000Z");
    expect(seenAt(now)).toBe("2026-11-30T11:00:00.000Z");
  });
});

describe("writes", () => {
  type Call = { url: string; init: RequestInit };
  const calls: Call[] = [];
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    calls.length = 0;
    resetSession();
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return Response.json(url === "/api/session" ? { token: "tok" } : { etag: "e2", policy: {}, changes: [] });
    }) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
  test("savePolicy is one PUT with If-Match and only what changed", async () => {
    await savePolicy({ protect: "ask" }, "E1");
    const put = calls.find((c) => c.url !== "/api/session")!;
    expect([put.init.method, put.url, (put.init.headers as Record<string, string>)["If-Match"]]).toEqual(["PUT", "/api/policy", "E1"]);
    expect(JSON.parse(put.init.body as string)).toEqual({ protect: "ask" });
  });
  test("a 412 asks for a reload, anything else shows the server's message", () => {
    expect(policyFailure(new ApiWriteError("PUT", "/api/policy", 412, "stale"))).toMatchObject({ reload: true });
    expect(policyFailure(new Error("boom"))).toEqual({ text: "boom", reload: false });
  });
});
