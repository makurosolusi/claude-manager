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
});
const labels = async (smart: unknown, deps: Partial<SmartCheckDeps> = ok()) =>
  (await checkSmart({ smart } as Partial<Config>, deps)).map((c) => `${c.ok === true ? "ok" : c.ok}: ${c.label}`);

describe("doctor smart section", () => {
  test("healthy defaults", async () => {
    expect(await labels(undefined)).toEqual([
      "ok: mod: installed, hash and file modes match",
      `ok: claude ${MOD_MIN_CLAUDE_VERSION} supports mods (>= ${MOD_MIN_CLAUDE_VERSION})`,
      "ok: plan guard: on",
      "ok: budget: off (no spend limits enforced; a notice appears past the daily guide)",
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
    expect(l.find((x) => x.startsWith("warn: plan guard: off (plan mode can run on an expensive model)"))).toEndWith('Fix: run "claude-manager dashboard"');
    expect(l).toContain("ok: budget: off (no spend limits enforced; a notice appears past the daily guide)");
  });

  test("budget shows today's level", async () => {
    expect(await labels({ budget: { enabled: true } }, { ...ok(), level: () => "warn" })).toContain("ok: budget: on, today warn");
  });

  test("an old smart.triage key adds no triage line", async () => {
    const l = await labels({ triage: { mode: "auto" } });
    expect(l.some((x) => x.includes("triage"))).toBe(false);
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
