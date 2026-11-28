import { describe, expect, test } from "bun:test";
import { compileSnapshot } from "../src/policy/policy.compile.ts";
import { DEFAULT_DELEGATION, delegatedCaps, delegationOf } from "../src/policy/policy.delegation.ts";
import { DEFAULT_GRANT_TTL_MIN, GRANT_TTL_MAX_MIN, grantScope } from "../src/policy/policy.grants.ts";
import { applyPreset, assertPolicy, setDelegation } from "../src/policy/policy.service.ts";
import { baseConfig, policyConfig } from "./policy.eval.fixture.ts";

const cfg = (delegation?: object) => baseConfig({ policy: { ...policyConfig("balanced"), ...(delegation ? { delegation } : {}) } });
const EMPTY_MANIFEST = { installs: {} } as unknown as Parameters<typeof compileSnapshot>[1]; // test-only

describe("defaults", () => {
  test("constants", () => {
    expect(DEFAULT_DELEGATION).toEqual({ enabled: true, caps: ["read", "edit", "test", "shell", "web", "mcp", "git", "agents"], maxTtlMin: 720 });
    expect(DEFAULT_GRANT_TTL_MIN).toBe(120);
    expect(GRANT_TTL_MAX_MIN).toBe(1440);
  });
  test("a missing key or field reads as the default", () => {
    expect(delegationOf(undefined)).toEqual(DEFAULT_DELEGATION);
    expect(delegationOf(cfg().policy)).toEqual(DEFAULT_DELEGATION);
    expect(delegationOf(cfg({ enabled: false }).policy)).toEqual({ ...DEFAULT_DELEGATION, enabled: false });
    expect(delegatedCaps(cfg(), "m1")).toEqual([...DEFAULT_DELEGATION.caps]);
  });
});

describe("delegatedCaps", () => {
  test("off → none; a managers entry narrows; an unknown manager gets the global caps", () => {
    expect(delegatedCaps(cfg({ enabled: false }), "m1")).toEqual([]);
    const c = cfg({ caps: ["read", "edit", "shell"], managers: { m1: ["shell", "web"] } });
    expect(delegatedCaps(c, "m1")).toEqual(["shell"]);
    expect(delegatedCaps(c, "m2")).toEqual(["read", "edit", "shell"]);
    expect(delegatedCaps(c, "__proto__")).toEqual(["read", "edit", "shell"]);
  });
  test("push only in bypass", () => {
    expect(grantScope({ enabled: true, caps: ["shell"] }, "m1", true)).toEqual(["shell", "push"]);
    expect(grantScope({ enabled: true, caps: ["shell", "push"] }, "m1", false)).toEqual(["shell"]);
    expect(grantScope({ enabled: false, caps: ["shell"] }, "m1", true)).toEqual([]);
  });
});

describe("validation", () => {
  test("assertPolicy accepts delegation and rejects bad values", () => {
    expect(() => assertPolicy({ ...policyConfig("balanced"), delegation: {} })).not.toThrow();
    expect(() => assertPolicy({ ...policyConfig("balanced"), delegation: { ...DEFAULT_DELEGATION, managers: { m1: ["edit"] } } })).not.toThrow();
    const bad: [unknown, RegExp][] = [
      [[], /expected an object/], [{ extra: 1 }, /unknown field "extra"/], [{ enabled: "yes" }, /enabled/],
      [{ caps: ["root"] }, /unknown capability/], [{ caps: ["push"] }, /push is owner-only/], [{ caps: ["edit", "edit"] }, /twice/],
      [{ maxTtlMin: 0 }, /maxTtlMin/], [{ maxTtlMin: 1441 }, /maxTtlMin/], [{ maxTtlMin: 1.5 }, /maxTtlMin/],
      [{ managers: [] }, /managers: expected an object/], [{ managers: { "a/b": ["edit"] } }, /bad manager id/],
      [{ managers: { m1: ["push"] } }, /push is owner-only/], [JSON.parse('{"managers":{"__proto__":["edit"]}}'), /bad manager id/],
    ];
    for (const [delegation, re] of bad) expect(() => assertPolicy({ ...policyConfig("balanced"), delegation })).toThrow(re);
  });
  test("setDelegation merges, validates and can drop managers", () => {
    const a = setDelegation(cfg(), { caps: ["read", "edit"], managers: { m1: ["edit"] } });
    expect(a.policy!.delegation).toEqual({ enabled: true, caps: ["read", "edit"], maxTtlMin: 720, managers: { m1: ["edit"] } });
    const b = setDelegation(a, { maxTtlMin: 60, managers: null });
    expect(b.policy!.delegation).toEqual({ enabled: true, caps: ["read", "edit"], maxTtlMin: 60 });
    expect(() => setDelegation(a, { maxTtlMin: 5000 })).toThrow(/maxTtlMin/);
    expect(() => setDelegation(a, "on")).toThrow(/expected an object/);
    expect(() => setDelegation(baseConfig(), {})).toThrow(/no permission policy/);
  });
  test("a preset change keeps delegation", () => {
    const c = setDelegation(cfg(), { enabled: false });
    expect(applyPreset(c, "strict", "user").policy!.delegation).toEqual(c.policy!.delegation!);
  });
});

describe("snapshot", () => {
  test("compiles delegate from config, defaults when absent", () => {
    expect(compileSnapshot(cfg(), EMPTY_MANIFEST).delegate).toEqual({ enabled: true, caps: [...DEFAULT_DELEGATION.caps], maxTtlMin: DEFAULT_DELEGATION.maxTtlMin });
    const c = setDelegation(cfg(), { caps: ["edit"], managers: { m1: ["edit"] }, maxTtlMin: 45 });
    expect(compileSnapshot(c, EMPTY_MANIFEST).delegate).toEqual({ enabled: true, caps: ["edit"], managers: { m1: ["edit"] }, maxTtlMin: 45 });
  });
});
