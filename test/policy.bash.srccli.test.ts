import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isHostControl } from "../src/policy/policy.bash.host.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

// Release review r82: forged decisions by a worker, and `bun src/cli.ts` only counts inside a claude-manager checkout.
const { ctx, write, call } = useProject();
const ADD = 'claude-manager decisions add --worker coder --decision declined --reason "x" --risk low --reversible yes --outside-project no --secrets no';

describe("decisions add: a worker is control, a main session is not", () => {
  test("a worker is denied to-manager under the default presets; a main session is not control", () => {
    const s = snapshotFor("autonomous", {}, { workersAskManager: true });
    expect(isHostControl(ADD, true)).toBe(true);
    expect(isHostControl(ADD, false)).toBe(false);
    expect(call(s, "coder", "Bash", { command: ADD })).toMatchObject({ decision: "deny", cap: "control", rule: "to-manager:role:coder.control" });
    const main = decide({ tool_name: "Bash", tool_input: { command: ADD }, cwd: ctx.project }, s, nodePolicyFs, { HOME: ctx.home });
    expect(main.cap).not.toBe("control");
  });
});

describe("bun src/cli.ts is control only in a claude-manager checkout", () => {
  test("a checkout (policy/policy.compile.ts beside cli.ts) is control, another project is plain shell", () => {
    const cm = `${ctx.root}/cm`;
    write(`${cm}/src/cli.ts`);
    write(`${cm}/src/policy/policy.compile.ts`);
    write(`${ctx.root}/other/src/cli.ts`);
    for (const c of [`bun ${cm}/src/cli.ts policy apply`, "bun src/cli.ts policy apply", "bun run src/cli.ts policy apply"]) {
      expect([c, isHostControl(c, false, cm)]).toEqual([c, true]);
    }
    expect(isHostControl("bun src/cli.ts policy apply", false, `${ctx.root}/other`)).toBe(false);
    expect(isHostControl(`bun ${ctx.root}/other/src/cli.ts build`, false, ctx.project)).toBe(false);
    expect(isHostControl(`bun ${cm}/src/cli.ts doctor`, false, ctx.project)).toBe(false);
  });
});

describe("bun src/cli.ts keeps the checkout path in its original case", () => {
  // The lookup stats the path as typed: on a case-sensitive disk (Linux CI) a lowercased path is a different directory.
  test("a checkout under a mixed-case dir is control", () => {
    const cm = `${ctx.root}/CmCheckOut`;
    write(`${cm}/src/cli.ts`);
    write(`${cm}/src/policy/policy.compile.ts`);
    expect(isHostControl(`bun ${cm}/src/cli.ts policy apply`, false, ctx.project)).toBe(true);
    expect(isHostControl(`bun "${cm}/src/cli.ts" policy apply`, false, ctx.project)).toBe(true);
    expect(isHostControl(`bun CmCheckOut/src/cli.ts policy apply`, false, ctx.root)).toBe(true);
    expect(isHostControl(`bun ${cm}/src/cli.ts doctor`, false, ctx.project)).toBe(false);
  });
});
