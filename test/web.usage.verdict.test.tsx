import { afterAll, describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { smartDefaults } from "../src/config/config.smart.ts";
import type { BudgetLevel, BudgetState } from "../src/host/host.types.ts";
import type { TeamSpendResponse } from "../src/server/team.spend.api.ts";
import { setCurrentLang as setLang } from "../src/lang/lang.ts";
import { BudgetLimits } from "../src/web/components/budget.limits.tsx";
import { limitLabel } from "../src/web/components/cost.chart.tsx";
import { SpendBar, UsageAdvice, UsageVerdict, type UsageVerdictProps } from "../src/web/components/usage.answer.tsx";
import { managerPersona, botName } from "../src/web/lib/bot.persona.ts";
import { fmtUsd } from "../src/web/lib/format.ts";
import { causeText, daysOver, spenders, suggestions, todayVerdict, type SuggestionFacts } from "../src/web/lib/usage.verdict.ts";

// test-only fixtures
const state = (spent: number, limit = 15, level: BudgetLevel = "ok"): BudgetState => ({ level, spentTodayUsd: spent, limitTodayUsd: limit, perManager: {}, at: "2026-12-26T10:00:00Z" });
const team = (id: string | null, agents: TeamSpendResponse["items"][number]["agents"]) => ({ id, name: id ?? "Outside teams", manager: id ? "manager" : null, color: null, icon: null, cost_usd: 0, requests: 1, unpriced: 0, agents, more: 0 });
const TEAMS: TeamSpendResponse = {
  items: [team("default", [{ name: "manager", cost_usd: 30, requests: 1, manager: true }, { name: "coder", cost_usd: 15, requests: 1 }, { name: "other", cost_usd: 40, requests: 1 }]), team(null, [{ name: "coder", cost_usd: 5, requests: 1 }])],
  total_cost: 100, truncated: false,
};
const row = (day: string, cost_usd: number) => ({ day, model: "claude-opus-4", cost_usd }) as never;
const MAX = managerPersona("default").nickname;
const CODER = botName("coder");
const view = (spent: number, enabled = true, limit = 15) => {
  const smart = smartDefaults();
  smart.budget.enabled = enabled;
  return { state: state(spent, limit), settings: smart.budget, override: smart.budgetOverride, smart, etag: "e", warnings: [] };
};
const html = (el: ReactElement) => renderToStaticMarkup(el).replaceAll("&#x27;", "'");
const verdict = (over: Partial<UsageVerdictProps>) =>
  html(createElement("p", null, createElement(UsageVerdict, { view: view(1), onRetry: () => {}, ctl: { state: state(1), busy: false, error: null, onOverride: () => {} }, readOnly: false, loading: "Loading period", ...over })));
const facts = (over: Partial<SuggestionFacts> = {}): SuggestionFacts => ({
  budget: { enabled: true, dailyUsd: 15 }, rows: [row("2026-12-01", 16), row("2026-12-02", 17), row("2026-12-03", 10), row("2026-12-03", 10), row("2026-12-04", 1)], days: 30,
  teams: TEAMS, leftover: { line: "2 leftover processes still running, using 300 MB.", action: "Review on Machine" }, budgetHref: "#/settings/budget", agentHref: (a) => `#/agents/${a}`, ...over,
});

afterAll(() => setLang("en"));

describe("english", () => {
  test("today's verdict, every branch", () => {
    setLang("en");
    expect(todayVerdict(true, state(16.2))).toEqual({ level: "bad", title: "Today's limit is used up", line: "$16.20 of $15.00 on managers' chats · managers are paused until midnight", canAdd: true });
    expect(todayVerdict(true, state(2, 15, "paused"))).toEqual({ level: "bad", title: "A spending limit is reached", line: "$2.00 on managers' chats today · some managers are paused", canAdd: false });
    expect(todayVerdict(true, state(12))).toMatchObject({ level: "warn", title: "Close to today's limit", line: "$12.00 of $15.00 on managers' chats" });
    expect(todayVerdict(true, state(0.64))).toMatchObject({ level: "good", title: "Within today's limit", line: "$0.64 of $15.00 on managers' chats" });
    expect(todayVerdict(true, state(3, 0))).toMatchObject({ level: "unknown", title: "Today $3.00 on managers' chats", line: "no daily limit is set" });
    expect(todayVerdict(false, state(16))).toEqual({ level: "unknown", title: "Today $16.00 on managers' chats", line: "nothing is paused at a limit", canAdd: false });
  });

  test("the weekly limit: all managers are paused, adding to today helps nothing, the limits do", () => {
    setLang("en");
    for (const spent of [2, 16]) {
      const week: BudgetState = { ...state(spent, 15, "paused"), weekUsedUp: true };
      expect(todayVerdict(true, week)).toEqual({ level: "bad", title: "The weekly limit is used up", line: `${fmtUsd(spent)} on managers' chats today · all managers are paused by the weekly limit`, canAdd: false, toLimits: true });
      const shown = verdict({ view: { ...view(spent), state: week } });
      expect(shown).not.toContain("+$5 today");
      expect(shown).not.toContain("midnight");
      expect(shown).toContain('href="#/settings/budget"');
      expect(verdict({ view: { ...view(spent), state: week }, readOnly: true })).not.toContain("href=");
    }
  });

  test("the cause names who used the most, and only with a total", () => {
    setLang("en");
    expect(spenders(TEAMS).map((s) => [s.name, s.usd])).toEqual([[MAX, 30], [CODER, 20]]);
    // $50 of the $100 is under no agent's name, more than the top one: only "of your agents" is true.
    expect(causeText(TEAMS, "30d")).toBe(`Of your agents, ${MAX} used the most in 30 days: $30.00, 30%`);
    const named = { ...TEAMS, total_cost: 60 };
    expect(causeText(named, "30d")).toBe(`${MAX} used the most in 30 days: $30.00, 50%`);
    expect(causeText(named, "all")).toBe(`${MAX} used the most overall: $30.00, 50%`);
    expect(causeText({ items: [], total_cost: 0, truncated: false }, "30d")).toBe("");
    expect(causeText(undefined, "30d")).toBe("");
  });

  test("worth doing: each suggestion has its threshold, and nothing means none", () => {
    setLang("en");
    expect(daysOver(facts().rows, 15)).toBe(3);
    expect(daysOver(facts().rows, 0)).toBe(0);
    expect(suggestions(facts()).map((s) => [s.name, s.action, s.href])).toEqual([
      ["3 of 30 days cost more than $15.00 in total", "Change the limit", "#/settings/budget"],
      [`${CODER} costs the most of your helpers: $20.00, 20%`, "Choose its model", "#/agents/coder"],
      ["2 leftover processes still running, using 300 MB.", "Review on Machine", "#/machine"],
    ]);
    // The count is of all sessions, the limit of managers' chats only: the reason says so.
    expect(suggestions(facts())[0]!.why).toBe("The limit counts only your managers' chats; the rest are sessions of your own.");
    const off = suggestions(facts({ budget: { enabled: false, dailyUsd: 15 } }))[0]!;
    expect([off.action, off.why]).toEqual(["Change the amount", "The daily notice counts only your managers' chats; the rest are sessions of your own."]);
    expect(suggestions(facts({ budget: { enabled: true, dailyUsd: 16.5 }, teams: { ...TEAMS, total_cost: 200 }, leftover: null }))).toEqual([]);
    expect(suggestions(facts({ budget: undefined, teams: undefined, leftover: null }))).toEqual([]);
  });

  test("page states: over, near, within, off, loading, error, read-only", () => {
    setLang("en");
    const over = verdict({ view: view(16), cause: "Max used the most" });
    expect(over).toContain("Today's limit is used up · $16.00 of $15.00 · managers are paused until midnight · Max used the most".split(" · ")[0]!);
    expect(over).toContain("+$5 today");
    expect(over).toContain("Max used the most");
    expect(verdict({ view: view(13) })).toContain("Close to today's limit");
    expect(verdict({ view: view(1) })).toContain("Within today's limit");
    expect(verdict({ view: view(1, false) })).toContain("nothing is paused at a limit");
    expect(verdict({ view: undefined })).toBe("<p>Loading period</p>");
    const error = verdict({ view: undefined, error: new Error("x") });
    expect(error).toContain("Couldn't read today's budget");
    expect(error).toContain("Retry");
    const readOnly = verdict({ view: view(16), readOnly: true });
    expect(readOnly).toContain("Today's limit is used up");
    expect(readOnly).not.toContain("+$5 today");
    expect(verdict({ view: view(16), ctl: { state: state(16), busy: false, error: "could not add", onOverride: () => {} } })).toContain('role="alert"');
  });

  test("the bar exists only for a limit that pauses; advice is gone when empty", () => {
    setLang("en");
    expect(html(createElement(SpendBar, { view: view(7.5) }))).toContain('aria-valuenow="50"');
    expect(html(createElement(SpendBar, { view: view(7.5, false) }))).toBe("");
    expect(html(createElement(SpendBar, { view: view(7.5, true, 0) }))).toBe("");
    expect(html(createElement(UsageAdvice, { items: [] }))).toBe("");
    const out = html(createElement(UsageAdvice, { items: suggestions(facts()) }));
    expect(out).toContain("Worth doing");
    expect(out).toContain('href="#/settings/budget"');
    expect(limitLabel(15)).toBe("Daily limit $15.00");
  });

  test("the limits card says one sentence that fits the switch, and never calls an unpaused amount a limit", () => {
    setLang("en");
    const card = (enabled: boolean) => html(createElement(BudgetLimits, { budget: view(0, enabled).settings, managers: [], readOnly: false, busy: false, onSave: async () => true }));
    expect(card(true)).toContain("At the limit a manager stops after its turn; at 150% it is interrupted.");
    expect(card(false)).toContain("Nothing is paused. You get one notice a day past the daily amount.");
    expect(card(false)).toContain("Daily amount (USD)");
    expect(card(false)).not.toContain("Daily limit (USD)");
    expect(card(false)).toContain("How it counts");
  });
});

describe("indonesian", () => {
  test("verdict, cause and suggestions", () => {
    setLang("id");
    expect(todayVerdict(true, state(16)).title).toBe("Batas hari ini sudah habis");
    expect(todayVerdict(true, state(2, 15, "paused")).title).toBe("Sebuah batas biaya sudah tercapai");
    expect(todayVerdict(true, state(12)).title).toBe("Hampir mencapai batas hari ini");
    expect(todayVerdict(true, state(1)).title).toBe("Masih di bawah batas hari ini");
    expect(todayVerdict(true, state(3, 0)).line).toBe("batas harian tidak dipasang");
    expect(todayVerdict(false, state(3)).line).toBe("tidak ada yang dijeda karena batas");
    expect(causeText(TEAMS, "7d")).toBe(`Di antara agent Anda, ${MAX} paling banyak memakai dalam 7 hari: ${fmtUsd(30)}, 30%`);
    expect(suggestions(facts()).map((s) => s.action)).toEqual(["Ubah batas", "Pilih modelnya", "Review on Machine"]);
    expect(suggestions(facts())[0]!.name).toBe(`3 dari 30 hari biayanya total lebih dari ${fmtUsd(15)}`);
    expect(suggestions(facts({ budget: { enabled: false, dailyUsd: 15 } }))[0]!.action).toBe("Ubah jumlahnya");
    expect(limitLabel(15)).toBe(`Batas harian ${fmtUsd(15)}`);
    expect(verdict({ view: undefined, error: new Error("x") })).toContain("Anggaran hari ini tidak bisa dibaca");
  });
});
