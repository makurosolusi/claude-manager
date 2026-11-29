import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import type { Config } from "../src/config/config.store.ts";
import type { Manifest } from "../src/install/install.manifest.ts";
import { compileSnapshot } from "../src/policy/policy.compile.ts";
import { parseSnapshot } from "../src/policy/policy.eval.ts";
import {
  applyPreset, assertPolicy, cellValue, finalizeExpiredTemporary, setCell, setOverrides, setTemporary,
} from "../src/policy/policy.service.ts";
import { baseConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { bash } = useProject();
const NOW = new Date("2026-11-28T12:00:00.000Z"); // test-only
const HOUR = 3_600_000;
const at = (h: number) => new Date(NOW.getTime() + h * HOUR);
const UNTIL = at(24).toISOString();
const MANIFEST = { installs: {} } as unknown as Manifest; // test-only: no managed agent files
const balanced = (): Config => applyPreset(baseConfig(), "balanced", "user");
const temp = () => setTemporary(balanced(), "coder", "shell", "allow", UNTIL, NOW);

describe("setTemporary", () => {
  test("sets the cell and records from/until", () => {
    const c = temp();
    expect(cellValue(c, "coder", "shell")).toBe("allow");
    expect(c.policy!.temporary).toEqual([{ row: "coder", cap: "shell", decision: "allow", from: "ask", until: UNTIL }]);
  });
  test("re-setting keeps the original from", () => {
    const c = setTemporary(setTemporary(balanced(), "coder", "shell", "deny", UNTIL, NOW), "coder", "shell", "allow", at(30).toISOString(), NOW);
    expect(c.policy!.temporary).toEqual([{ row: "coder", cap: "shell", decision: "allow", from: "ask", until: at(30).toISOString() }]);
  });
  test("refuses a past until, the current value, push allow and unknown rows", () => {
    expect(() => setTemporary(balanced(), "coder", "shell", "allow", at(-1).toISOString(), NOW)).toThrow("until must be a future ISO time");
    expect(() => setTemporary(balanced(), "coder", "edit", "allow", UNTIL, NOW)).toThrow("coder.edit is already allow");
    expect(() => setTemporary(balanced(), "coder", "push", "allow", UNTIL, NOW)).toThrow("push is owner-only");
    expect(() => setTemporary(balanced(), "ghost", "shell", "allow", UNTIL, NOW)).toThrow(CliError);
  });
  test("a direct setCell (approve or revoke) ends the temporary entry", () => {
    const c = setCell(temp(), "coder", "shell", "allow");
    expect(c.policy!.temporary).toBeUndefined();
    expect(cellValue(c, "coder", "shell")).toBe("allow");
  });
  test("assertPolicy refuses a malformed entry", () => {
    const bad = (t: unknown) => () => assertPolicy({ ...balanced().policy!, temporary: t });
    expect(bad({})).toThrow("expected a list");
    expect(bad([{ row: "coder", cap: "push", decision: "allow", from: "ask", until: UNTIL }])).toThrow("push is owner-only");
    expect(bad([{ row: "coder", cap: "shell", decision: "allow", from: "ask", until: "soon" }])).toThrow("expected an ISO time");
    const one = { row: "coder", cap: "shell", decision: "allow", from: "ask", until: UNTIL };
    expect(bad([one, one])).toThrow("listed twice");
  });
});

describe("finalizeExpiredTemporary", () => {
  test("before until → the same config", () => {
    const c = temp();
    expect(finalizeExpiredTemporary(c, at(23))).toBe(c);
  });
  test("after until → the cell reverts and the entry is dropped", () => {
    const c = finalizeExpiredTemporary(temp(), at(24));
    expect(cellValue(c, "coder", "shell")).toBe("ask");
    expect(c.policy!.temporary).toBeUndefined();
    expect(c.policy!.overrides.coder).toBeUndefined();
  });
  test("a cell the owner changed since is left alone", () => {
    const c = temp();
    const changed = setOverrides(c, { coder: { shell: "deny" } }); // entry stays, cell no longer holds the temporary value
    const done = finalizeExpiredTemporary(changed, at(25));
    expect(cellValue(done, "coder", "shell")).toBe("deny");
    expect(done.policy!.temporary).toBeUndefined();
  });
});

describe("snapshot and hook", () => {
  test("compile emits the fallback only while the cell holds the temporary value", () => {
    expect(compileSnapshot(temp(), MANIFEST).temporary).toEqual({ "coder.shell": { until: UNTIL, fallback: "ask" } });
    expect(compileSnapshot(setOverrides(temp(), { coder: { shell: "deny" } }), MANIFEST).temporary).toBeUndefined();
    expect(compileSnapshot(balanced(), MANIFEST).temporary).toBeUndefined();
  });
  test("parseSnapshot keeps a valid field and refuses a bad one", () => {
    const snap = compileSnapshot(temp(), MANIFEST);
    expect(parseSnapshot(JSON.stringify(snap)).temporary).toEqual(snap.temporary);
    expect(() => parseSnapshot(JSON.stringify({ ...snap, temporary: { "coder.shell": { until: "x", fallback: "ask" } } }))).toThrow("bad temporary");
    expect(() => parseSnapshot(JSON.stringify({ ...snap, temporary: { "coder.shell": { until: UNTIL, fallback: "yes" } } }))).toThrow("bad temporary");
  });
  test("decide uses the fallback after until, with nothing else running", () => {
    const snap = snapshotFor("balanced", { coder: { shell: "allow" } }, { temporary: { "coder.shell": { until: new Date(Date.now() + HOUR).toISOString(), fallback: "ask" } } });
    expect(bash(snap, "coder", "ls")).toMatchObject({ decision: "allow", rule: "role:coder.shell" });
    const expired = { ...snap, temporary: { "coder.shell": { until: new Date(Date.now() - 1000).toISOString(), fallback: "ask" as const } } };
    expect(bash(expired, "coder", "ls")).toMatchObject({ decision: "ask", rule: "role:coder.shell" });
    expect(bash({ ...expired, escalate: true }, "coder", "ls")).toMatchObject({ decision: "deny", rule: "escalated:role:coder.shell" });
    expect(snap.matrix.coder!.shell).toBe("allow"); // the snapshot itself is never mutated
  });
  test("a fallback restores the owner's push allow; junk keys are ignored", () => {
    const snap = snapshotFor("balanced", {}, {
      temporary: { "coder.push": { until: "2000-01-01T00:00:00.000Z", fallback: "allow" }, "__proto__.shell": { until: "2000-01-01T00:00:00.000Z", fallback: "allow" }, nodot: { until: "2000-01-01T00:00:00.000Z", fallback: "allow" } },
    });
    expect(bash(snap, "coder", "git push origin main")).toMatchObject({ decision: "allow", rule: "owner-only:allowed" });
    expect(bash(snap, "coder", "ls").decision).toBe("ask");
  });
  test("a temporary push ask over the owner's allow is fine; a temporary push allow never is", () => {
    const owner = setCell(balanced(), "coder", "push", "allow");
    const c = setTemporary(owner, "coder", "push", "ask", UNTIL, NOW);
    expect(c.policy!.temporary).toEqual([{ row: "coder", cap: "push", decision: "ask", from: "allow", until: UNTIL }]);
    expect(cellValue(finalizeExpiredTemporary(c, at(25)), "coder", "push")).toBe("allow");
  });
});
