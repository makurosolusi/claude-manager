import { afterEach, describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SmartSettings } from "../src/config/config.smart.ts";
import { smartDefaults } from "../src/config/config.smart.ts";
import type { Approval } from "../src/host/approvals.ts";
import type { BudgetLevel, BudgetState, ManagerRecord } from "../src/host/host.types.ts";
import { ApprovalCard } from "../src/web/components/approval.card.tsx";
import { BudgetBar } from "../src/web/components/budget.bar.tsx";
import { BudgetLimits } from "../src/web/components/budget.limits.tsx";
import { RoutingSettings } from "../src/web/components/budget.routing.tsx";
import { ManagerModelPicker } from "../src/web/components/manager.model.picker.tsx";
import { ManagersView } from "../src/web/components/managers.view.tsx";
import { TriageSettings } from "../src/web/components/triage.settings.tsx";
import { UsageChips } from "../src/web/components/usage.chips.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { clampTriageCap, limitsPatch, offModels, parseLimit, rateChip, triageGate, triageTodayText, type BudgetCtl } from "../src/web/lib/budget.model.ts";
import { applyEvent, emptyChat } from "../src/web/lib/managers.model.ts";
import { addBudgetOverride, AUTO_PATCH, failureOf, saveSmart, setManagerModel } from "../src/web/lib/smart.client.ts";
import { BudgetSettings } from "../src/web/pages/budget.page.tsx";

// test-only fixtures
const state = (level: BudgetLevel, spent = 4.2, limit = 20): BudgetState => ({ level, spentTodayUsd: spent, limitTodayUsd: limit, perManager: {}, at: "2026-11-29T10:00:00Z" });
const ctl = (level: BudgetLevel, over: Partial<BudgetCtl> = {}): BudgetCtl => ({ state: state(level), busy: false, error: null, onOverride: () => {}, ...over });
const html = (el: ReactElement) => renderToStaticMarkup(el);
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: "m1", cwd: "/Users/dev/code/web", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const turnEnd = (models?: { model: string; costUsd: number }[]) => ({ type: "turn_end", subtype: "success", isError: false, costUsd: 0.1, durationMs: 5, terminalReason: null, userMessageUuid: "u1", ...(models ? { models } : {}) }) as never;

/** Every element in a not-yet-rendered tree that has an `onClick` (hook-free components only). */
function clickables(node: ReactNode, out: ReactElement<{ onClick?: (e: unknown) => void }>[] = []): ReactElement<{ onClick?: (e: unknown) => void }>[] {
  if (Array.isArray(node)) node.forEach((n) => clickables(n, out));
  else if (isValidElement<{ children?: ReactNode; onClick?: (e: unknown) => void }>(node)) {
    if (node.props.onClick) out.push(node as never);
    clickables(node.props.children, out);
  }
  return out;
}

describe("budget bar", () => {
  test("ok: the spend and a fill, no note and no button", () => {
    const out = html(createElement(BudgetBar, { budget: ctl("ok"), readOnly: false }));
    expect(out).toContain("Today $4.20 of $20.00");
    expect(out).toContain('aria-valuenow="21"');
    expect(out).toContain("bg-tone-success");
    expect(out).not.toContain("Saver mode on");
    expect(out).not.toContain("+$5 today");
  });

  test("warn: Saver mode on, still no button", () => {
    const out = html(createElement(BudgetBar, { budget: ctl("warn"), readOnly: false }));
    expect(out).toContain("Saver mode on");
    expect(out).toContain("bg-tone-warning");
    expect(out).not.toContain("+$5 today");
  });

  test("paused and runaway: Paused by budget, +$5 today and the budget link", () => {
    for (const level of ["paused", "runaway"] as const) {
      const out = html(createElement(BudgetBar, { budget: ctl(level), readOnly: false }));
      expect(out).toContain("Paused by budget");
      expect(out).toContain("+$5 today");
      expect(out).toContain("bg-tone-danger");
      expect(out).toContain('href="#/managers/budget"');
    }
  });

  test("the +$5 button calls onOverride; read-only shows no button at all", () => {
    let taps = 0;
    const bar = BudgetBar({ budget: ctl("paused", { onOverride: () => { taps++; } }), readOnly: false });
    clickables(bar).forEach((b) => b.props.onClick?.({}));
    expect(taps).toBe(1);
    expect(clickables(BudgetBar({ budget: ctl("paused"), readOnly: true }))).toHaveLength(0);
    expect(html(createElement(BudgetBar, { budget: ctl("paused"), readOnly: true }))).toContain("Paused by budget");
  });

  test("a manager with its own limit shows its own level in the session header", () => {
    const s = { ...state("ok"), perManager: { m1: { level: "paused" as const, spentTodayUsd: 3, limitTodayUsd: 3 } } };
    expect(html(createElement(BudgetBar, { budget: ctl("ok", { state: s }), readOnly: false, managerId: "m1" }))).toContain("Paused by budget");
    expect(html(createElement(BudgetBar, { budget: ctl("ok", { state: s }), readOnly: false, managerId: "m2" }))).not.toContain("Paused by budget");
  });

  test("the Managers list shows the bar, and none without a budget", () => {
    const base = {
      live: { data: { managers: [rec()], others: [], max: 3 }, error: undefined, loading: false, connected: true, summaries: {}, health: {}, reload: () => {} },
      approvals: [], requests: [], deviceNames: {}, canWrite: true, readOnly: false, hostBusy: false, busyId: null, otherFail: null,
      onStartHost: () => {}, onNew: () => {}, onDevices: () => {}, onContinue: () => {}, onAnswered: () => {},
    };
    expect(html(createElement(ManagersView, { ...base, budget: ctl("warn") }))).toContain("Today $4.20 of $20.00");
    expect(html(createElement(ManagersView, base))).not.toContain("Today $");
  });
});

describe("budget requests", () => {
  const orig = globalThis.fetch;
  let calls: { url: string; init?: RequestInit }[] = [];
  const stub = (status: number, body: unknown) => {
    resetSession();
    calls = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return String(url) === "/api/session" ? Response.json({ token: "t", write: true }) : new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
  };
  afterEach(() => { globalThis.fetch = orig; resetSession(); });

  test("+$5 posts the override with confirm", async () => {
    stub(200, {});
    await addBudgetOverride();
    const c = calls.find((x) => x.url === "/api/budget/override")!;
    expect(c.init?.method).toBe("POST");
    expect(JSON.parse(String(c.init?.body))).toEqual({ confirm: true });
  });

  test("a save sends If-Match and the patch; a 412 becomes a Reload prompt", async () => {
    stub(412, { error: "config changed" });
    const err = await saveSmart({ routing: "saver" }, "etag-1").catch((e: unknown) => e);
    const c = calls.find((x) => x.url === "/api/smart")!;
    expect(c.init?.method).toBe("PUT");
    expect((c.init?.headers as Record<string, string>)["If-Match"]).toBe("etag-1");
    expect(JSON.parse(String(c.init?.body))).toEqual({ routing: "saver" });
    expect(failureOf(err)).toEqual({ text: "Settings changed since this page loaded.", reload: true });
    expect(failureOf(new Error("boom"))).toEqual({ text: "boom", reload: false });
  });

  test("the model picker request names the manager and the tier alias, or null for the role default", async () => {
    stub(200, rec());
    await setManagerModel("m1", "haiku");
    await setManagerModel("m1", null);
    const posts = calls.filter((x) => x.url === "/api/managers/m1/model");
    expect(posts.map((p) => JSON.parse(String(p.init?.body)))).toEqual([{ model: "haiku" }, { model: null }]);
  });
});

describe("budget page", () => {
  const view = (smart: SmartSettings = smartDefaults()) => ({ state: state("ok"), settings: smart.budget, override: smart.budgetOverride, smart, etag: "e", warnings: [] });
  const page = (readOnly = false, smart?: SmartSettings) =>
    html(createElement(BudgetSettings, { view: view(smart), managers: [rec()], stats: { decisions: 12, agreement: 0.8, available: true }, readOnly, busy: false, save: async () => true }));

  test("shows the limits form, routing, plan guard and triage", () => {
    const out = page();
    expect(out).toContain("Daily limit (USD)");
    expect(out).toContain("Weekly limit (USD)");
    expect(out).toContain("Budget on");
    expect(out).toContain("Save limits");
    expect(out).toContain("code/web");
    expect(out).toContain("Routing mode");
    expect(out).toContain("Keeps plan mode on the manager&#x27;s model (stops a hidden Sonnet switch)");
    expect(out).toContain("Triage mode");
    expect(out).toContain("Today $4.20 of $20.00");
  });

  test("read-only: everything shows, controls are disabled, no Save button", () => {
    const out = page(true);
    expect(out).toContain("Daily limit (USD)");
    expect(out).not.toContain("Save limits");
    expect(out).toMatch(/<select[^>]*disabled/);
  });

  test("a limits draft becomes a PUT body: empty weekly clears, empty manager rows are dropped, bad input names the field", () => {
    expect(limitsPatch({ dailyUsd: "25", weeklyUsd: "", perManager: { a: { dailyUsd: "3", weeklyUsd: "" }, b: { dailyUsd: "", weeklyUsd: "" } } }))
      .toEqual({ budget: { dailyUsd: 25, weeklyUsd: null, perManager: { a: { dailyUsd: 3 } } } });
    expect(limitsPatch({ dailyUsd: "", weeklyUsd: "", perManager: {} })).toHaveProperty("error");
    expect(limitsPatch({ dailyUsd: "5", weeklyUsd: "x", perManager: {} })).toHaveProperty("error");
    expect(parseLimit("0")).toBeUndefined();
  });

  test("routing explains the mode and the plan guard", () => {
    const out = html(createElement(RoutingSettings, { routing: "saver", planGuard: true, readOnly: false, busy: false, onSave: async () => true }));
    expect(out).toContain("refuses per-call upgrades");
    expect(out).toMatch(/type="checkbox"[^>]*checked/);
  });

  test("limits form lists a manager that only exists in the config", () => {
    const s = smartDefaults();
    s.budget.perManager = { ghost: { dailyUsd: 2 } };
    expect(html(createElement(BudgetLimits, { budget: s.budget, managers: [], readOnly: false, busy: false, onSave: async () => true }))).toContain("ghost");
  });
});

describe("triage settings", () => {
  const triage = (stats: Parameters<typeof triageGate>[0], mode: "off" | "shadow" | "auto" = "shadow") =>
    html(createElement(TriageSettings, { mode, dailyCap: 200, stats, readOnly: false, busy: false, onSave: async () => true }));

  test("shows today's calls and cost from the host, and nothing for them while it is down", () => {
    expect(triage({ decisions: 12, agreement: 0.8, available: true, today: { calls: 7, spentUsd: 0.034 } })).toContain("7 calls today · $0.03");
    expect(triage({ decisions: 0, agreement: 0, available: false })).not.toContain("calls today");
    expect(triageTodayText(undefined)).toBeNull();
  });

  test("the daily cap field shows the saved cap with its range; typed values are rounded and clamped", () => {
    const out = triage(undefined);
    expect(out).toContain("Daily cap (calls)");
    expect(out).toMatch(/type="number"[^>]*min="1"[^>]*max="2000"[^>]*value="200"/);
    expect(out).toContain("Save cap");
    expect([clampTriageCap("50"), clampTriageCap("0"), clampTriageCap("-3"), clampTriageCap("99999"), clampTriageCap("12.6")]).toEqual([50, 1, 1, 2000, 13]);
    expect([clampTriageCap(""), clampTriageCap("abc")]).toEqual([null, null]);
    expect(html(createElement(TriageSettings, { mode: "shadow", dailyCap: 5, stats: undefined, readOnly: true, busy: false, onSave: async () => true }))).not.toContain("Save cap");
  });

  test("auto is disabled below 50 decisions or 95% agreement and says why", () => {
    const out = triage({ decisions: 12, agreement: 0.8, available: true });
    expect(out).toContain("12 decisions · 80% agreement — needs 50 and 95%");
    expect(out).toMatch(/<option value="auto" disabled/);
    expect(triage({ decisions: 60, agreement: 0.9, available: true })).toMatch(/<option value="auto" disabled/);
  });

  test("auto is offered once both thresholds are met; the host being down keeps it off", () => {
    expect(triage({ decisions: 50, agreement: 0.95, available: true })).not.toMatch(/<option value="auto" disabled/);
    expect(triage({ decisions: 0, agreement: 0, available: false })).toMatch(/<option value="auto" disabled/);
    expect(triageGate({ decisions: 0, agreement: 0, available: false }).text).toContain("unavailable");
    expect(triage(undefined)).toMatch(/<option value="auto" disabled/);
  });

  test("a triage that is already auto stays selectable, and enabling it always carries confirm", () => {
    expect(triage({ decisions: 0, agreement: 0, available: false }, "auto")).not.toMatch(/<option value="auto" disabled/);
    expect(AUTO_PATCH).toEqual({ triage: { mode: "auto" }, confirm: true });
  });
});

describe("model picker", () => {
  const picker = (m: Partial<ManagerRecord>, onPick = (_m: string | null) => {}) => ManagerModelPicker({ manager: { model: m.model, mode: m.mode ?? "chat" }, busy: false, itemClass: "x", onPick: (v) => onPick(v) });

  test("lists the three tiers and the role default with a cost hint, current one checked", () => {
    const out = html(createElement(ManagerModelPicker, { manager: { model: "sonnet", mode: "chat" }, busy: false, itemClass: "x", onPick: () => {} }));
    for (const t of ["Haiku", "cheapest", "Sonnet", "balanced", "Opus", "strongest", "Role default"]) expect(out).toContain(t);
    expect(out).toContain("applies from the next turn");
    expect(out.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html(createElement(ManagerModelPicker, { manager: { mode: "chat" }, busy: false, itemClass: "x", onPick: () => {} }))).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*Role default/s);
  });

  test("a full model id counts as its tier", () => {
    const out = html(createElement(ManagerModelPicker, { manager: { model: "claude-haiku-4-5", mode: "chat" }, busy: false, itemClass: "x", onPick: () => {} }));
    expect(out).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*Haiku/s);
  });

  test("a terminal manager says the change applies within a few seconds", () => {
    expect(html(createElement(ManagerModelPicker, { manager: { mode: "terminal" }, busy: false, itemClass: "x", onPick: () => {} }))).toContain("applies within a few seconds");
  });

  test("a row calls onPick with the alias, and Role default with null", () => {
    const picked: (string | null)[] = [];
    clickables(picker({}, (m) => picked.push(m))).forEach((b) => b.props.onClick?.({}));
    expect(picked).toEqual(["haiku", "sonnet", "opus", null]);
  });
});

describe("usage chips", () => {
  const chat = (over: object) => ({ lastModels: null, rateLimit: null, ...over }) as never;

  test("a turn on another model shows 'ran on Sonnet · $0.08'", () => {
    const c = applyEvent(emptyChat(), turnEnd([{ model: "claude-opus-4-7", costUsd: 0.5 }, { model: "claude-sonnet-4-6", costUsd: 0.08 }]));
    expect(html(createElement(UsageChips, { manager: rec({ model: "opus" }), chat: c }))).toContain("ran on Sonnet · $0.08");
  });

  test("no chip when the turn stayed on the chosen model, or when the role default is unknown", () => {
    const same = chat({ lastModels: [{ model: "claude-haiku-4-5", costUsd: 0.01 }] });
    expect(html(createElement(UsageChips, { manager: rec({ model: "haiku" }), chat: same }))).not.toContain("ran on");
    expect(offModels([{ model: "claude-sonnet-4-6", costUsd: 1 }], { agent: "coder" })).toEqual([]);
    expect(offModels([{ model: "claude-sonnet-4-6", costUsd: 1 }], { agent: "manager" })).toHaveLength(1); // unset = Opus for a manager
  });

  test("the model chip names the choice", () => {
    expect(html(createElement(UsageChips, { manager: rec({ model: "sonnet" }) }))).toContain("Sonnet");
    expect(html(createElement(UsageChips, { manager: rec() }))).toContain("Role default");
  });

  test("rate limit: '5-hour limit 63%' neutral, warning above 80%", () => {
    expect(rateChip({ type: "rate_limit", window: "five_hour", usedPct: 63 })).toEqual({ text: "5-hour limit 63%", tone: "neutral" });
    expect(rateChip({ type: "rate_limit", window: "five_hour", usedPct: 80 })?.tone).toBe("neutral");
    expect(rateChip({ type: "rate_limit", window: "five_hour", usedPct: 85 })?.tone).toBe("warning");
    expect(rateChip({ type: "rate_limit", window: "five_hour" })).toBeNull();
    const out = html(createElement(UsageChips, { manager: rec(), chat: chat({ rateLimit: { type: "rate_limit", window: "five_hour", usedPct: 85 } }) }));
    expect(out).toContain("5-hour limit 85%");
    expect(out).toContain("text-tone-warning-fg");
  });

  test("the chat state keeps the last turn's models and the latest rate-limit reading", () => {
    let c = applyEvent(emptyChat(), { type: "rate_limit", window: "five_hour", usedPct: 40 });
    c = applyEvent(c, { type: "rate_limit", window: "seven_day", usedPct: 12 });
    expect(c.rateLimit).toMatchObject({ window: "seven_day", usedPct: 12 });
    c = applyEvent(c, turnEnd([{ model: "claude-sonnet-4-6", costUsd: 0.08 }]));
    expect(c.lastModels).toEqual([{ model: "claude-sonnet-4-6", costUsd: 0.08 }]);
    expect(emptyChat()).toMatchObject({ lastModels: null, rateLimit: null });
  });
});

describe("approval triage line", () => {
  const approval = (over: Partial<Approval> = {}): Approval => ({
    id: "a1", managerId: "m1", requestId: "p1", tool: "Bash", kind: "tool", input: { command: "git status" },
    createdAt: "2026-11-29T10:01:00Z", expiresAt: null, status: "pending", ...over,
  });
  const card = (a: Approval, readOnly = false) => html(createElement(ApprovalCard, { approval: a, deviceNames: {}, readOnly }));

  test("allow reads 'Triage: looks safe', ask shows the reason; both are text, not buttons", () => {
    const safe = card(approval({ triage: { verdict: "allow", reason: "read-only", at: "t" } }));
    expect(safe).toContain("Triage: looks safe");
    expect(safe.match(/<button/g)).toHaveLength(2); // Allow and Deny only
    const ask = card(approval({ triage: { verdict: "ask", reason: "writes outside the project", at: "t" } }));
    expect(ask).toContain("Triage: ask (writes outside the project)");
    expect(ask).toContain("text-muted-foreground");
    expect(ask.match(/<button/g)).toHaveLength(2);
  });

  test("no triage, no line; read-only still shows the verdict", () => {
    expect(card(approval())).not.toContain("Triage");
    const ro = card(approval({ triage: { verdict: "allow", reason: "r", at: "t" } }), true);
    expect(ro).toContain("Triage: looks safe");
    expect(ro).not.toContain("<button");
  });
});
