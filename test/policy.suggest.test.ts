import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import type { BlockCount } from "../src/db/policy.repository.ts";
import { effectivePolicy } from "../src/policy/policy.effective.ts";
import { newRequest } from "../src/policy/policy.request.ts";
import { applyPreset, setCell } from "../src/policy/policy.service.ts";
import { nextStep, SUGGEST_MAX, suggest, suggestReason } from "../src/policy/policy.suggest.ts";
import type { PolicyChange, PolicyRequest } from "../src/policy/policy.types.ts";
import { baseConfig } from "./policy.eval.fixture.ts";

const NOW = new Date("2026-11-28T12:00:00.000Z"); // test-only
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
const count = (role: string, cap: string, o: Partial<BlockCount> = {}): BlockCount =>
  ({ role, cap, denied: 0, asked: 0, recent: 0, lastAt: at(48), ...o });
const req = (c: PolicyChange, extra: Partial<PolicyRequest> = {}): PolicyRequest => ({ ...newRequest({ changes: [c], reason: "x" }, NOW), ...extra });

// coder: shell = ask, web = deny, edit = allow (all set explicitly so the test does not depend on preset tables).
let config: Config = applyPreset(baseConfig(), "balanced", "user");
const other = effectivePolicy(config).map((r) => r.row).find((r) => r !== "main" && r !== "coder" && r !== "unknown")!;
config = setCell(setCell(setCell(setCell(config, "coder", "shell", "ask"), "coder", "web", "deny"), "coder", "edit", "allow"), other, "shell", "ask");
const keys = (items: { row: string; cap: string }[]) => items.map((i) => `${i.row}.${i.cap}`);

describe("suggest: ranking", () => {
  test("most blocked first; an ask weighs less than a block; recent blocks weigh more", () => {
    const counts = [
      count("coder", "shell", { asked: 8 }), // 2
      count("coder", "web", { denied: 3 }), // 3
      count(other, "shell", { denied: 1, recent: 1 }), // 2, newer than coder.shell
    ];
    counts[0]!.lastAt = at(30);
    counts[2]!.lastAt = at(2);
    const items = suggest(counts, config, [], NOW);
    expect(keys(items)).toEqual(["coder.web", `${other}.shell`, "coder.shell"]);
  });
  test("recent bonus can outrank a larger old count", () => {
    const items = suggest([count("coder", "shell", { denied: 4 }), count("coder", "web", { denied: 3, recent: 3 })], config, [], NOW);
    expect(keys(items)).toEqual(["coder.web", "coder.shell"]);
  });
  test("top five only; items carry counts, risk and reason", () => {
    const rows = ["read", "edit", "test", "shell", "web", "agents", "git", "mcp"];
    const items = suggest(rows.map((c, i) => count("coder", c, { denied: i + 1 })), config, [], NOW);
    expect(items.length).toBeLessThanOrEqual(SUGGEST_MAX);
    const shell = suggest([count("coder", "shell", { denied: 5, asked: 4, lastAt: at(5) })], config, [], NOW)[0]!;
    expect(shell).toEqual({ row: "coder", cap: "shell", from: "ask", to: "allow", blocked: 5, asked: 4, lastAt: at(5), risk: "high", reason: suggestReason(9) });
  });
});

describe("suggest: exclusions and the step rule", () => {
  test("any row and capability may be suggested, main and push included; unknown capabilities never", () => {
    const counts = [count("main", "push", { denied: 9 }), count("coder", "push", { denied: 8 }), count("coder", "bogus", { denied: 9 })];
    expect(suggest(counts, config, [], NOW).map((x) => `${x.row}.${x.cap}`)).toEqual(["main.push", "coder.push"]);
  });
  test("a cell that already allows has no step", () => {
    expect(suggest([count("coder", "edit", { denied: 9 })], config, [], NOW)).toEqual([]);
  });
  test("unknown rows are left out", () => {
    expect(suggest([count("ghost", "shell", { denied: 9 })], config, [], NOW)).toEqual([]);
  });
  test("a pending request or a denial under 24 h hides the cell; an old denial or an approved request does not", () => {
    const shell = (decision: "allow") => ({ row: "coder", capability: "shell" as const, decision });
    const counts = [count("coder", "shell", { denied: 5 })];
    expect(suggest(counts, config, [req(shell("allow"))], NOW)).toEqual([]);
    expect(suggest(counts, config, [req(shell("allow"), { status: "denied", answeredAt: at(2) })], NOW)).toEqual([]);
    expect(suggest(counts, config, [req(shell("allow"), { status: "denied", answeredAt: at(30) })], NOW)).toHaveLength(1);
    expect(suggest(counts, config, [req(shell("allow"), { status: "approved", answeredAt: at(2) })], NOW)).toHaveLength(1);
  });
  test("no active policy → nothing", () => {
    expect(suggest([count("coder", "shell", { denied: 5 })], baseConfig(), [], NOW)).toEqual([]);
  });
  test("step rule: ask → allow, deny → ask, never deny → allow", () => {
    const items = suggest([count("coder", "shell", { denied: 5 }), count("coder", "web", { denied: 5 })], config, [], NOW);
    expect(items.find((i) => i.cap === "shell")).toMatchObject({ from: "ask", to: "allow" });
    expect(items.find((i) => i.cap === "web")).toMatchObject({ from: "deny", to: "ask", risk: "low" });
    expect(nextStep("allow")).toBeUndefined();
    expect(nextStep("default")).toBeUndefined();
  });
});
