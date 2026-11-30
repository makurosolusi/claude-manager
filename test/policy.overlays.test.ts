import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { assertDelegation, DEFAULT_DELEGATE_CAPS, delegationOf } from "../src/policy/policy.delegation.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import {
  activeOverlays, delegationProblem, type Overlay, overlaysPath, readOverlays, updateOverlays, withNight, writeOverlays,
} from "../src/policy/policy.overlays.ts";
import { applyPreset, cellValue, migratePolicy, setCell } from "../src/policy/policy.service.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date("2026-11-29T10:00:00.000Z"); // test-only
const M1 = "m1-session"; // test-only
const later = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
const ov = (o: Partial<Overlay> = {}): Overlay => ({ id: "o1", row: "coder", cap: "shell", until: later(60), by: "owner", ...o });
const scope = { caps: ["shell", "edit"] as Overlay["cap"][], maxTtlMin: 120 };

describe("activeOverlays", () => {
  test("an unexpired overlay lifts its cell; an expired one is ignored", () => {
    writeOverlays([ov(), ov({ id: "old", until: later(-1) })], new Date(NOW.getTime() - 120_000));
    expect(activeOverlays(nodePolicyFs, "any", NOW).map((o) => o.id)).toEqual(["o1"]);
    expect(activeOverlays(nodePolicyFs, "any", new Date(Date.parse(later(61))))).toEqual([]);
  });

  test("a manager overlay applies only in its own session and inside the delegation scope and TTL", () => {
    const mine = ov({ id: "g", by: `manager:${M1}` });
    writeOverlays([mine, ov({ id: "push", cap: "push", by: `manager:${M1}` }), ov({ id: "long", until: later(600), by: `manager:${M1}` })], NOW);
    expect(activeOverlays(nodePolicyFs, "other", NOW, scope)).toEqual([]);
    expect(activeOverlays(nodePolicyFs, M1, NOW, scope).map((o) => o.id)).toEqual(["g"]);
  });

  test("the file is 0600 and a malformed file reads as no overlay", () => {
    writeOverlays([ov()], NOW);
    expect(statSync(overlaysPath()).mode & 0o777).toBe(0o600);
    Bun.write(overlaysPath(), "{not json");
    expect(readOverlays(nodePolicyFs)).toEqual([]);
  });

  test("updateOverlays prunes expired entries and withNight swaps only the sleep ones", async () => {
    writeOverlays([ov(), ov({ id: "s1", by: "sleep" })], NOW);
    await updateOverlays(nodePolicyFs, (l) => withNight(l, [ov({ id: "s2", by: "sleep" })]), NOW);
    expect(readOverlays(nodePolicyFs).map((o) => o.id)).toEqual(["o1", "s2"]);
    await updateOverlays(nodePolicyFs, () => [], NOW);
    expect(() => readFileSync(overlaysPath())).toThrow();
  });

  test("updateOverlays makes the host dir 0700, also when nothing changes, and repairs a 0755 one", async () => {
    const mode = () => statSync(dirname(overlaysPath())).mode & 0o777;
    await updateOverlays(nodePolicyFs, (l) => l, NOW);
    expect(mode()).toBe(0o700);
    chmodSync(dirname(overlaysPath()), 0o755);
    await updateOverlays(nodePolicyFs, (l) => l, NOW);
    expect(mode()).toBe(0o700);
  });

  test("a fresh install and policy apply leave the host dir 0700", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => applyPreset(c, "balanced", "user"));
    expect(statSync(dirname(overlaysPath())).mode & 0o777).toBe(0o700);
  });

  test("r151: updateOverlays waits for another writer's lock, then reads its result", async () => {
    mkdirSync(dirname(overlaysPath()), { recursive: true });
    const lock = `${overlaysPath()}.lock`;
    writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: hostname(), startedAt: new Date().toISOString() }));
    const pending = updateOverlays(nodePolicyFs, (l) => [...l, ov({ id: "late" })], NOW);
    await Bun.sleep(100);
    writeOverlays([ov({ id: "first" })], NOW); // the lock holder's write
    expect(readOverlays(nodePolicyFs).map((o) => o.id)).toEqual(["first"]);
    rmSync(lock);
    await pending;
    expect(readOverlays(nodePolicyFs).map((o) => o.id)).toEqual(["first", "late"]);
  });
});

describe("delegation", () => {
  test("a manager grant outside the scope or over the TTL is rejected", () => {
    expect(delegationProblem(ov({ cap: "push" }), scope, NOW)).toContain("outside the delegated scope");
    expect(delegationProblem(ov({ until: later(121) }), scope, NOW)).toContain("120-minute limit");
    expect(delegationProblem(ov({ until: later(120) }), scope, NOW)).toBeNull();
  });

  test("defaults leave out push, secrets and control; the owner may add them; maxTtlMin stays within 1440", () => {
    expect(DEFAULT_DELEGATE_CAPS).not.toContain("push");
    expect(DEFAULT_DELEGATE_CAPS).not.toContain("secrets");
    expect(DEFAULT_DELEGATE_CAPS).not.toContain("control");
    expect(DEFAULT_DELEGATE_CAPS).toContain("shell");
    expect(() => assertDelegation({ caps: ["push", "secrets", "control"] })).not.toThrow();
    expect(() => assertDelegation({ maxTtlMin: 1441 })).toThrow("1 to 1440");
    expect(() => assertDelegation({ managers: {} })).toThrow('unknown field "managers"');
  });
});

describe("migratePolicy (v1 → v2)", () => {
  test("drops escalate, managers and protectRecursiveDelete, turns temporary cells into owner overlays", () => {
    const base = applyPreset(baseConfig(), "balanced", "user");
    const lifted = setCell(base, "coder", "shell", "allow");
    const v1 = {
      ...lifted,
      policy: {
        ...lifted.policy!, escalate: true, protectRecursiveDelete: true, delegation: { enabled: false, caps: ["read"], maxTtlMin: 60, managers: { m: ["read"] } },
        temporary: [{ row: "coder", cap: "shell", decision: "allow", from: "ask", until: later(30) }],
      },
    } as unknown as Config;
    const { config, overlays } = migratePolicy(v1, NOW);
    const p = config.policy as unknown as Record<string, unknown>;
    expect(p.escalate).toBeUndefined();
    expect(p.temporary).toBeUndefined();
    expect(p).not.toHaveProperty("protectRecursiveDelete");
    expect(cellValue(config, "coder", "delete")).toBe("ask"); // on (the old default): delete keeps its Ask
    expect(delegationOf(config.policy)).toEqual({ caps: [], maxTtlMin: 60 });
    expect(cellValue(config, "coder", "shell")).toBe("ask");
    expect(overlays).toMatchObject([{ row: "coder", cap: "shell", until: later(30), by: "owner" }]);
    expect(migratePolicy(config, NOW).overlays).toEqual([]);
  });

  test("protectRecursiveDelete: false becomes delete Allow on main and every role row, keeps an owner cell, and is idempotent", () => {
    const base = setCell(applyPreset(baseConfig(), "balanced", "user"), "coder", "delete", "deny");
    const v1 = { ...base, policy: { ...base.policy!, protectRecursiveDelete: false } } as unknown as Config;
    const { config } = migratePolicy(v1, NOW);
    expect(config.policy).not.toHaveProperty("protectRecursiveDelete");
    for (const row of ["main", "manager", "reviewer", "writer", "unknown"]) expect([row, cellValue(config, row, "delete")]).toEqual([row, "allow"]);
    expect(cellValue(config, "coder", "delete")).toBe("deny");
    expect(config.policy!.overrides.coder).toEqual({ delete: "deny" });
    expect(migratePolicy(config, NOW).config).toEqual(config);
  });
});
