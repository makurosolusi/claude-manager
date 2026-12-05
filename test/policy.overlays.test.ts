import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { assertDelegation, DEFAULT_DELEGATE_CAPS } from "../src/policy/policy.delegation.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { activeOverlays, delegationProblem, type Overlay, overlaysPath, readOverlays, updateOverlays, writeOverlays } from "../src/policy/policy.overlays.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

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
    expectMode(overlaysPath(), 0o600);
    Bun.write(overlaysPath(), "{not json");
    expect(readOverlays(nodePolicyFs)).toEqual([]);
  });

  test("updateOverlays prunes expired entries and removes an empty file", async () => {
    writeOverlays([ov()], NOW);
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

  test("defaults leave out only control; the owner may add it; maxTtlMin stays within 1440", () => {
    expect(DEFAULT_DELEGATE_CAPS).not.toContain("control");
    for (const cap of ["push", "secrets", "delete", "shell"] as const) expect(DEFAULT_DELEGATE_CAPS).toContain(cap);
    expect(() => assertDelegation({ caps: ["push", "secrets", "control"] })).not.toThrow();
    expect(() => assertDelegation({ maxTtlMin: 1441 })).toThrow("1 to 1440");
    expect(() => assertDelegation({ managers: {} })).toThrow('unknown field "managers"');
  });
});

