import { describe, expect, test } from "bun:test";
import { checkSmart, type SmartCheckDeps } from "../src/commands/doctor.smart.ts";
import type { Config } from "../src/config/config.store.ts";
import { MOD_MIN_CLAUDE_VERSION } from "../src/mod/mod.install.ts";
import { BUILTIN_AGENT_INFO } from "../src/roles/roles.builtins.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const ok = (): Partial<SmartCheckDeps> => ({
  mod: () => null,
  runVersion: async () => `${MOD_MIN_CLAUDE_VERSION} (Claude Code)`,
  level: () => "ok",
  stats: async () => ({ decisions: 80, agreement: 0.99, since: null, today: { calls: 0, spentUsd: 0 } }), // test-only
});
const labels = async (smart: unknown, deps: Partial<SmartCheckDeps> = ok()) =>
  (await checkSmart({ smart } as Partial<Config>, deps)).map((c) => `${c.ok === true ? "ok" : c.ok}: ${c.label}`);

describe("doctor smart section", () => {
  test("healthy defaults", async () => {
    expect(await labels(undefined)).toEqual([
      "ok: mod: installed, hash and file modes match",
      `ok: claude ${MOD_MIN_CLAUDE_VERSION} supports mods (>= ${MOD_MIN_CLAUDE_VERSION})`,
      "ok: plan guard: on",
      "ok: budget: on, today ok",
    "ok: Budgets are enforced while the dashboard runs (it refreshes spend every few seconds)",
      "ok: triage: shadow",
      "ok: Plugin security guard not active on this account: claude-manager's mod never registers permission hooks",
    ]);
  });

  test("a mod problem warns with a fix hint", async () => {
    const [mod] = await labels(undefined, { ...ok(), mod: () => "x/mod content differs from this build (sha256 mismatch)" });
    expect(mod).toStartWith("warn: mod: x/mod content differs");
    expect(mod).toContain("reinstalled");
  });

  test.each([["1.0.0 (Claude Code)", "claude 1.0.0"], ["garbage", "claude (version unknown)"]])("old or unknown claude warns: %p", async (v, want) => {
    const [, claude] = await labels(undefined, { ...ok(), runVersion: async () => v });
    expect(claude).toStartWith(`warn: ${want}`);
  });

  test("plan guard off and budget off are stated", async () => {
    const l = await labels({ planGuard: false, budget: { enabled: false } });
    expect(l).toContain("warn: plan guard: off (plan mode can run on an expensive model)");
    expect(l).toContain("ok: budget: off (no spend limits enforced)");
  });

  test("budget shows today's level", async () => {
    expect(await labels(undefined, { ...ok(), level: () => "warn" })).toContain("ok: budget: on, today warn");
  });

  test("triage auto is fine while eligible and warns when it no longer is", async () => {
    expect((await labels({ triage: { mode: "auto" } }))).toContain("ok: triage: auto (80 shadow decisions, 99% agreement)");
    const weak = await labels({ triage: { mode: "auto" } }, { ...ok(), stats: async () => ({ decisions: 5, agreement: 1, since: null, today: { calls: 0, spentUsd: 0 } }) });
    expect(weak.find((x) => x.includes("triage:"))).toStartWith("warn: triage: auto but the shadow stats no longer qualify");
    const down = await labels({ triage: { mode: "auto" } }, { ...ok(), stats: async () => null });
    expect(down.find((x) => x.includes("triage:"))).toContain("host is not running");
  });

  test("the host is not asked unless triage is auto", async () => {
    const stats = async () => {
      throw new Error("must not be called");
    };
    expect(await labels({ triage: { mode: "off" } }, { ...ok(), stats })).toContain("ok: triage: off");
  });
});

describe("builtins text", () => {
  test("Explore inherits the manager's model and says how claude-manager routes it", () => {
    const e = BUILTIN_AGENT_INFO.Explore!;
    expect(e.model).toBe("inherit");
    expect(e.description).toContain("Inherits the manager's model");
    expect(e.description).toContain("basic tier");
    expect(e.description).not.toContain("opus");
  });
});
