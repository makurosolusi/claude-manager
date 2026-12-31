import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { FULL_SUITE_REASON, FULL_SUITE_RULE, fullSuiteDeny } from "../src/policy/policy.fullsuite.ts";
import { MAX_TEST_FILES, TEST_SCOPE_REASON, TEST_SCOPE_RULE } from "../src/policy/policy.testscope.ts";
import type { HookInput, PolicyEnv } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The owner's rule: the full test suite runs only in CI or on their order (`claude-manager test --full`). The hook denies a
// raw full run for the manager and its workers; targeted tests and type checks stay allowed.
useTempHome();
const { ctx, write } = useProject();

const run = (command: string, worker: boolean, env: PolicyEnv = {}, protect: "off" | "ask" | "manager" = "off") => {
  const input: HookInput = { tool_name: "Bash", tool_input: { command }, cwd: ctx.project, session_id: "s-1", ...(worker ? { agent_id: "a1", agent_type: "coder" } : {}) };
  return decide(input, snapshotFor(protect), nodePolicyFs, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project, ...env });
};
const pkg = (dir: string, test: string) => write(join(dir, "package.json"), JSON.stringify({ scripts: { test } }));

const FULL = [
  "bun test", "bun test --timeout 5000", "bun test 2>&1 | tail -40", "bun test --bail --timeout=9000", "cd feedback-server && bun test",
  "to.sh 280 bun test", "timeout 300 bun test", "gtimeout -k 5 300 bun test 2>&1 | tail", "FOO=1 bun test", "CI=true bun test",
  "echo x | bun test", "git status; bun test --coverage", "bash -c 'bun test'", "/opt/bun/bin/bun test",
];
const SCRIPT_FULL = ["bun run test", "npm test", "npm t", "npm run test", "pnpm test", "yarn test", "bun run test --timeout 5000", "npm test -- --bail"];
const TARGETED = [
  "bun test test/peers*", "bun test ./x.test.ts", "bun test test/policy.fullsuite.test.ts --timeout 5000", "bun test -t 'full suite'",
  "echo x | bun test test/policy.*", "to.sh 280 bun test test/a.test.ts", "bun run test test/a.test.ts", "npm test -- test/a.test.ts",
  "claude-manager test --changed", "claude-manager test --full", "bunx tsc --noEmit", "bun run typecheck", "bun run build", "echo bun test",
  "grep -rn 'bun test' src", "git log --oneline -3",
];

describe("full test suite", () => {
  for (const worker of [false, true]) {
    const who = worker ? "a worker" : "the manager";
    test(`${who}: a raw full run is denied with the owner's message`, () => {
      pkg(ctx.project, "bun test");
      for (const command of [...FULL, ...SCRIPT_FULL]) {
        const r = run(command, worker);
        expect([command, r.decision, r.rule, r.reason]).toEqual([command, "deny", FULL_SUITE_RULE, FULL_SUITE_REASON]);
      }
    });

    test(`${who}: targeted tests and type checks stay allowed`, () => {
      pkg(ctx.project, "bun test");
      for (const protect of ["off", "ask", "manager"] as const) {
        for (const command of TARGETED) expect([command, run(command, worker, {}, protect).rule]).not.toEqual([command, FULL_SUITE_RULE]);
      }
    });
  }

  test("CI=true or CI=1 in the hook's environment allows it", () => {
    pkg(ctx.project, "bun test");
    for (const CI of ["true", "1"]) for (const command of [...FULL, ...SCRIPT_FULL]) expect(run(command, true, { CI }).rule).not.toBe(FULL_SUITE_RULE);
    expect(run("bun test", true, { CI: "false" }).rule).toBe(FULL_SUITE_RULE);
  });

  test("a test script is judged by what it runs, read from the folder the command cds into", () => {
    pkg(ctx.project, "bun test test/unit");
    for (const command of SCRIPT_FULL) expect(run(command, true).rule).not.toBe(FULL_SUITE_RULE);
    pkg(join(ctx.project, "sub"), "bun test --timeout 9000");
    expect(run("cd sub && bun run test", true).rule).toBe(FULL_SUITE_RULE);
    pkg(ctx.project, "npm run test:all");
    expect(run("npm test", true).rule).not.toBe(FULL_SUITE_RULE);
    pkg(ctx.project, "tsc --noEmit && bun test");
    expect(run("bun run test", true).rule).toBe(FULL_SUITE_RULE);
  });

  test("no package.json, or a broken one, decides nothing for a script run", () => {
    expect(run("bun run test", true).rule).not.toBe(FULL_SUITE_RULE);
    write(join(ctx.project, "package.json"), "{not json");
    expect(run("npm test", true).rule).not.toBe(FULL_SUITE_RULE);
  });

  describe("broad runs (tests stay on the changed feature)", () => {
    /** `n` test files under test/ named `<prefix>.<i>.test.ts`. */
    const files = (prefix: string, n: number) => {
      for (let i = 0; i < n; i++) write(join(ctx.project, "test", `${prefix}.${i}.test.ts`), "");
    };
    const BROAD = [
      "bun test test", "bun test test/", "bun test ./test", "bun test .", "bun test ./", "bun test src", "bun test '**/*.test.ts'",
      "bun test test/** --timeout 5000", "bun test ..", "bun scripts/test.shard.ts 1 3", "bun run scripts/test.shard.ts 2 3",
      "echo x | bun test test", "cd sub && bun test .", "bun test --timeout 5000 ./test/",
    ];

    for (const worker of [false, true]) {
      test(`${worker ? "a worker" : "the manager"}: a whole folder, a catch-all or the shard runner is denied with the scope message`, () => {
        for (const command of BROAD) {
          const r = run(command, worker);
          expect([command, r.decision, r.rule, r.reason]).toEqual([command, "deny", TEST_SCOPE_RULE, TEST_SCOPE_REASON]);
        }
        expect(TEST_SCOPE_REASON).toContain("Name the test files of the feature you changed, or the bug's test");
      });
    }

    test(`more than ${MAX_TEST_FILES} test files is denied; a narrow prefix or explicit files are allowed`, () => {
      files("web.dock", 3);
      files("policy.a", 40);
      files("policy.b", 40);
      const denied = ["bun test test/policy.", "bun test test/policy.*", "bun test policy -t foo", "bun test -t 'full suite'", "bun test test/policy.a test/policy.b"];
      for (const command of denied) expect([command, run(command, true).rule]).toEqual([command, TEST_SCOPE_RULE]);
      const allowed = [
        "bun test test/web.dock", "bun test test/policy.a", "bun test test/policy.a.*", "bun test test/web.dock.0.test.ts test/policy.b.1.test.ts",
        "bun test ./test/policy.a.1.test.ts --timeout 5000", "echo x | bun test test/policy.b.*",
      ];
      for (const command of allowed) expect([command, run(command, true).decision]).not.toEqual([command, "deny"]);
    });

    test("a brace list, variable or command substitution is broad in a repo past the cap, narrow in a small one", () => {
      const unseen = ["bun test test/{a,b}.test.ts", "bun test $FILES", "bun test \"$(git diff --name-only)\"", "bun test `cat list.txt`"];
      files("a", 3);
      for (const command of unseen) expect([command, run(command, true).rule]).not.toEqual([command, TEST_SCOPE_RULE]);
      files("b", MAX_TEST_FILES);
      for (const command of unseen) expect([command, run(command, true).rule]).toEqual([command, TEST_SCOPE_RULE]);
    });

    test("explicit existing test files are allowed without counting the folder; a missing one is counted", () => {
      files("big", MAX_TEST_FILES + 5);
      expect(run(`bun test test/big.0.test.ts ${join(ctx.project, "test", "big.1.test.ts")}`, true).rule).not.toBe(TEST_SCOPE_RULE);
      expect(run("bun test test/big.1.test.ts", true).rule).not.toBe(TEST_SCOPE_RULE);
      expect(run("bun test big.1", true).rule).not.toBe(TEST_SCOPE_RULE); // a prefix, counted: matches big.1 and big.10-19
      const many = Array.from({ length: MAX_TEST_FILES + 1 }, (_, i) => `test/big.${i}.test.ts`).join(" ");
      expect(run(`bun test ${many}`, true).rule).toBe(TEST_SCOPE_RULE);
    });

    test(`exactly ${MAX_TEST_FILES} files is allowed`, () => {
      files("x", MAX_TEST_FILES);
      expect(run("bun test test/x.", true).rule).not.toBe(TEST_SCOPE_RULE);
      files("y", 1);
      expect(run("bun test test/x. test/y.", true).rule).toBe(TEST_SCOPE_RULE);
    });

    test("a test script is judged by what it runs; one with no `bun test` and no arguments is broad", () => {
      pkg(ctx.project, "bun test test");
      expect(run("bun run test", true).rule).toBe(TEST_SCOPE_RULE);
      pkg(ctx.project, "vitest run");
      for (const command of ["npm test", "bun run test", "pnpm test"]) expect([command, run(command, true).rule]).toEqual([command, TEST_SCOPE_RULE]);
      expect(run("npm test -- src/a.test.ts", true).rule).not.toBe(TEST_SCOPE_RULE);
    });

    test("CI allows a broad run", () => {
      for (const command of BROAD) expect(run(command, true, { CI: "1" }).rule).not.toBe(TEST_SCOPE_RULE);
    });
  });

  describe("a small project's bare run", () => {
    const BARE = ["bun test", "bun test --bail --timeout 5000", "bun run test", "npm test", "npm t", "pnpm test", "yarn test"];
    const files = (n: number, dir = ctx.project) => {
      for (let i = 0; i < n; i++) write(join(dir, "test", `s.${i}.test.ts`), "");
    };
    const rules = (commands: string[]) => commands.map((c) => [c, run(c, true).rule ?? null]);

    test.each([12, MAX_TEST_FILES])("with %d test files it is allowed, for bun and another runner", (n) => {
      files(n);
      for (const script of ["bun test", "vitest run"]) {
        pkg(ctx.project, script);
        for (const command of BARE) {
          const r = run(command, true);
          expect([script, command, r.decision === "deny"]).toEqual([script, command, false]);
        }
      }
    });

    test(`with ${MAX_TEST_FILES + 1} it is refused: go on with targeted tests, no question`, () => {
      files(MAX_TEST_FILES + 1);
      pkg(ctx.project, "vitest run");
      expect(rules(["bun test", "npm test"])).toEqual([["bun test", FULL_SUITE_RULE], ["npm test", TEST_SCOPE_RULE]]);
      expect(run("bun test", true).reason).toContain("go on with targeted tests");
      expect(run("bun test", true).reason).not.toMatch(/ask the owner|May I run/i);
    });

    test.each([
      ["mocha", (i: number) => `test/unit/case${i}.js`], ["mocha", (i: number) => `pkg/__tests__/case${i}.mjs`],
      ["pytest", (i: number) => `test_${i}.py`], ["pytest", (i: number) => `lib/a${i}_test.py`],
      ["go test ./...", (i: number) => `a${i}_test.go`], ["rspec", (i: number) => `models/a${i}_spec.rb`],
    ])("another runner's own test files count too (%s, %p)", (script, name) => {
      pkg(ctx.project, script);
      files(3);
      const add = (from: number, to: number) => { for (let i = from; i < to; i++) write(join(ctx.project, name(i)), ""); };
      add(0, MAX_TEST_FILES - 3);
      expect(run("npm test", true).decision).not.toBe("deny"); // 60 in total
      add(MAX_TEST_FILES - 3, 300);
      expect(run("npm test", true)).toMatchObject({ decision: "deny", rule: TEST_SCOPE_RULE });
      expect(run("bun test", true).decision).not.toBe("deny"); // bun itself runs only its 3
    });

    test("no test files, or a folder that is not there, is refused as before", () => {
      pkg(ctx.project, "vitest run");
      expect(rules(["bun test", "npm test", "cd nowhere && bun test"])).toEqual(
        [["bun test", FULL_SUITE_RULE], ["npm test", TEST_SCOPE_RULE], ["cd nowhere && bun test", FULL_SUITE_RULE]]);
    });

    test.each([
      ["an unreadable folder", () => {
        write(join(ctx.project, "locked", "a.test.ts"), "");
        chmodSync(join(ctx.project, "locked"), 0o000);
      }],
      ["a folder deeper than the walk goes", () => write(join(ctx.project, ..."abcdefghijkl", "a.test.ts"), "")],
      ["more entries than the walk reads", () => {
        for (let i = 0; i <= 20_000; i++) writeFileSync(join(ctx.project, `f${i}`), "");
      }],
    ])("%s means the tests can't be counted: refused as before", (_, make) => {
      files(3);
      make();
      try {
        expect(run("bun test", true).rule).toBe(FULL_SUITE_RULE);
      } finally {
        if (existsSync(join(ctx.project, "locked"))) chmodSync(join(ctx.project, "locked"), 0o700); // so it can be removed
      }
    }, 30_000);

    test("a run moved where the folder change is not followed is refused as before", () => {
      files(3);
      const moved = ["cd ~ && bun test", "cd && bun test", "cd - && bun test", "cd \"$BIG\" && bun test", "pushd ../big && bun test", "bun --cwd ../big test", "bun test --cwd=../big", "bun test -c other.toml"];
      expect(rules(moved)).toEqual(moved.map((c) => [c, FULL_SUITE_RULE]));
      pkg(ctx.project, "cd ../big && vitest run");
      expect(run("npm test", true).rule).toBe(TEST_SCOPE_RULE);
    });

    test("the folder the command cds into is the one counted", () => {
      files(3);
      files(MAX_TEST_FILES + 1, join(ctx.project, "..", "big"));
      expect(run("cd ../big && bun test", true).rule).toBe(FULL_SUITE_RULE);
    });
  });

  // The rule alone: `decide`'s other guards have their own timing tests.
  test("hostile input stays fast", () => {
    pkg(ctx.project, "bun test");
    const cases: [string, boolean][] = [
      ["bun test ".repeat(20_000), false], [`${"cd a && ".repeat(20_000)}bun test`, true], [`to.sh ${"1 ".repeat(30_000)}bun test`, true],
      ["npm test; ".repeat(10_000), true], ["bun run test && ".repeat(10_000), true], [`bun test ${"--timeout ".repeat(30_000)}`, true],
    ];
    for (const [command, denied] of cases) {
      const t = performance.now();
      const r = fullSuiteDeny({ tool_name: "Bash", tool_input: { command }, cwd: ctx.project }, "coder", nodePolicyFs, {});
      expect(performance.now() - t).toBeLessThan(1000);
      expect(r?.rule === FULL_SUITE_RULE).toBe(denied);
    }
  });
});
