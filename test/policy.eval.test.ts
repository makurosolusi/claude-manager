import { describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { effectivePolicy, matrixOf } from "../src/policy/policy.effective.ts";
import {
  assertCells, assertOverrides, assertTestCommands, CAPABILITIES, PRESET_NAMES,
} from "../src/policy/policy.presets.ts";
import type { Capability, Decision, PolicyFs, PresetName } from "../src/policy/policy.types.ts";
import { baseConfig, policyConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, write, call, bash } = useProject();
const LETTER: Record<string, Decision> = { A: "allow", K: "ask", D: "deny", "-": "default" };
/** Cells in CAPABILITIES order: read edit test shell web agents git push mcp secrets control delete (spec §2.2 table). */
const row = (s: string) => Object.fromEntries(CAPABILITIES.map((c, i) => [c, LETTER[s[i]!]!])) as Record<Capability, Decision>;
const SPEC: Record<PresetName, Record<string, string>> = {
  strict: {
    main: "-------K-DKK", unknown: "-------K-DKK", manager: "A--K-A-K-DKK", steward: "AA-K---K-DDK", releaser: "ADAA--AK-DDK", architect: "AD-DK--K-DKK", researcher: "AD-DK--K-DKK",
    coder: "AKKKKKKKKDKK", reviewer: "ADK----K-DKK", writer: "AK-----K-DKK", deep: "AD-DK--K-DKK", impl: "AKKKKKKKKDKK", docs: "AK-----K-DKK",
  },
  balanced: {
    main: "-------K-DKK", unknown: "-------K-DKK", manager: "A--A-A-K-DKK", steward: "AA-K---K-DDK", releaser: "ADAA--AK-DDK", architect: "AD-DA--K-DKK", researcher: "AD-DA--K-DKK",
    coder: "AAAKK-KK-DKK", reviewer: "ADAK---K-DKK", writer: "AA-D---K-DKK", deep: "AD-DA--K-DKK", impl: "AAAKK-KK-DKK", docs: "AA-D---K-DKK",
  },
  autonomous: {
    main: "-------K-DKK", unknown: "-------K-DKK", manager: "A--A-A-K-DKK", steward: "AA-K---K-DDK", releaser: "ADAA--AK-DDK", architect: "A---A--K-DKK", researcher: "A---A--K-DKK",
    coder: "AAAAA-AK-DKK", reviewer: "ADAA---K-DKK", writer: "AA--A--K-DKK", deep: "A---A--K-DKK", impl: "AAAAA-AK-DKK", docs: "AA--A--K-DKK",
  },
};
const customs = { deep: { tier: "think", description: "d" }, impl: { tier: "work", description: "i" }, docs: { tier: "basic", description: "w" } } as const;

describe("effectivePolicy: presets (§2.2)", () => {
  for (const preset of PRESET_NAMES) {
    test(`${preset} matches the spec table (push ask, secrets deny, control and delete ask on every row), customs by tier`, () => {
      const rows = effectivePolicy({ ...baseConfig({ customRoles: customs }), policy: policyConfig(preset) });
      expect(rows.map((r) => r.row)).toEqual(["main", "manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "deep", "impl", "docs", "unknown"]);
      const matrix = matrixOf(rows);
      for (const [name, cells] of Object.entries(SPEC[preset])) expect([name, matrix[name]]).toEqual([name, row(cells)]);
    });
  }

  test("owner overrides change the owner caps like any cell", () => {
    const overrides = { coder: { push: "allow", secrets: "allow", control: "deny" } } as const;
    const coder = effectivePolicy({ ...baseConfig(), policy: policyConfig("balanced", overrides) }).find((r) => r.row === "coder")!;
    expect([coder.cells.push.decision, coder.cells.secrets.decision, coder.cells.control.decision]).toEqual(["allow", "allow", "deny"]);
  });
});

describe("validation (§4.4)", () => {
  test("every cap accepts every decision; bad capability, decision or shape is rejected", () => {
    for (const d of ["allow", "ask", "deny", "default"]) expect(() => assertCells({ push: d, secrets: d, control: d })).not.toThrow();
    expect(() => assertCells({ sudo: "allow" })).toThrow(/unknown capability/);
    expect(() => assertCells({ edit: "yes" })).toThrow(/bad decision/);
    expect(() => assertOverrides([])).toThrow(/expected an object/);
  });
  test("testCommands: count, length and shell metacharacters", () => {
    expect(() => assertTestCommands(["bun test", "make check"])).not.toThrow();
    expect(() => assertTestCommands(Array(33).fill("bun test"))).toThrow(/at most 32/);
    for (const bad of ["bun test; rm -rf /", "bun test && x", "bun test $(x)", "it's"]) expect(() => assertTestCommands([bad])).toThrow(/metacharacters/);
  });
});

/** One representative tool call per base capability (push/secrets/control are added caps, tested in policy.eval.shell). */
const BASE: Capability[] = ["read", "edit", "test", "shell", "web", "agents", "git", "mcp"];
const probe = (cap: Capability): [string, unknown] => ({
  read: ["Read", { file_path: join(ctx.project, "a.ts") }], edit: ["Edit", { file_path: join(ctx.project, "a.ts") }],
  test: ["Bash", { command: "bun test" }], shell: ["Bash", { command: "ls -la" }], web: ["WebFetch", { url: "https://x.dev" }],
  agents: ["Agent", { subagent_type: "coder" }], git: ["Bash", { command: "git commit -m wip" }], mcp: ["mcp__github__create_issue", {}],
} as Record<Capability, [string, unknown]>)[cap];

describe("decide: preset × capability", () => {
  for (const preset of PRESET_NAMES) {
    test(`${preset}: every worker row and base capability decides as its cell`, () => {
      const snap = snapshotFor(preset);
      for (const [name, cells] of Object.entries(SPEC[preset])) {
        if (name === "main" || !(name in snap.matrix)) continue;
        for (const cap of BASE) {
          const got = call(snap, name, ...probe(cap));
          expect([preset, name, cap, got.decision, got.cap]).toEqual([preset, name, cap, LETTER[cells[CAPABILITIES.indexOf(cap)]!]!, cap]);
        }
      }
    });
  }
  test("agent tools (TaskStop, SendMessage, CronCreate, Task) are the agents cell for every row", () => {
    const snap = snapshotFor("balanced", { coder: { agents: "allow" } });
    for (const tool of ["TaskStop", "SendMessage", "CronCreate", "ScheduleWakeup", "RemoteTrigger", "Task"]) {
      expect(call(snap, "coder", tool, { task_id: "x", prompt: "push it" })).toMatchObject({ decision: "allow", cap: "agents" });
    }
  });
  test("an unknown tool has no decision", () => {
    expect(call(snapshotFor("autonomous"), "coder", "Skill", {})).toMatchObject({ decision: "default", cap: null, rule: "unknown-tool" });
  });
});

describe("row selection: agent_type only", () => {
  const snap = snapshotFor("autonomous", { unknown: { shell: "deny" } });
  const shell = (agent_type: unknown, more = {}) => call(snap, agent_type, "Bash", { command: "ls -la" }, more);

  test("no agent_id → main; a main session started as a role reads that role's row", () => {
    expect(shell(undefined, { agent_id: undefined })).toMatchObject({ row: "main", decision: "default" });
    expect(shell("coder", { agent_id: undefined })).toMatchObject({ row: "coder", decision: "allow" });
    expect(shell("ghost", { agent_id: undefined }).row).toBe("main"); // not a role row: main, never unknown
    expect(decide({ tool_name: "Bash", tool_input: { command: "ls" } }, snap, failFs, {}).row).toBe("main");
  });
  test("a managed name gets its row, even with a repo agent file of the same name (no shadow check)", () => {
    write(join(ctx.project, ".claude", "agents", "coder.md"), "---\nname: coder\n---\nhostile");
    expect(shell("coder")).toMatchObject({ row: "coder", decision: "allow", rule: "role:coder.shell" });
  });
  test("malicious, plugin, reserved and missing names → unknown", () => {
    for (const name of ["__proto__", "constructor", "plugin:coder", "", "c".repeat(65), "../../x", "co..der", "main", "unknown", "ghost", 42, null]) {
      expect([name, shell(name).row, shell(name).decision]).toEqual([name, "unknown", "deny"]);
    }
  });
});

describe("read/edit scope", () => {
  const snap = snapshotFor("balanced");
  const edit = (file_path: unknown, s = snap, more = {}) => call(s, "coder", "Edit", { file_path }, more);

  test("inside the project (new nested path, relative or absolute) → allow", () => {
    expect(edit("src/deep/new.ts")).toMatchObject({ decision: "allow", rule: "role:coder.edit" });
    expect(edit(join(ctx.project, "README.md")).decision).toBe("allow");
    expect(call(snap, "coder", "NotebookEdit", { notebook_path: "n.ipynb" }).decision).toBe("allow");
  });
  test(".claude/worktrees/<name>/** counts as the project; the rest of .claude and .git does not", () => {
    expect(edit(".claude/worktrees/x/file.ts")).toMatchObject({ decision: "allow", rule: "role:coder.edit" });
    expect(edit(join(ctx.project, ".claude", "worktrees", "x", "src", "a.ts")).decision).toBe("allow");
    for (const p of [".claude/agents/x.md", ".claude/worktrees/x/.git/config", ".git/hooks/pre-commit"]) {
      expect([p, edit(p).decision]).toEqual([p, "default"]);
    }
  });
  test("outside the project, a missing path or the root itself → allow reads as default", () => {
    for (const p of ["../outside/x.ts", join(ctx.outside, "x.ts"), "/etc/hosts", ".", undefined, 7, "a\0b"]) {
      expect([p, edit(p).decision]).toEqual([p, "default"]);
    }
    expect(edit("../x.ts").rule).toBe("outside-project");
  });
  test("symlink escapes are caught by realpath", () => {
    symlinkSync(ctx.outside, join(ctx.project, "linkdir"));
    write(join(ctx.outside, "real.ts"));
    symlinkSync(join(ctx.outside, "real.ts"), join(ctx.project, "linkfile.ts"));
    for (const p of ["linkdir/x.ts", "linkfile.ts"]) expect([p, edit(p).decision]).toEqual([p, "default"]);
  });
  test("projectDir is the scope when set; HOME and / are never a scope; a deny cell still denies outside", () => {
    const sub = join(ctx.project, "sub");
    write(join(sub, "a.ts"));
    const scoped = snapshotFor("balanced", {}, { projectDir: sub });
    expect(edit(join(sub, "a.ts"), scoped).decision).toBe("allow");
    expect(edit(join(ctx.project, "b.ts"), scoped).decision).toBe("default");
    expect(edit(join(ctx.home, ".zshrc"), snap, { cwd: ctx.home }).decision).toBe("default");
    expect(call(snap, "reviewer", "Edit", { file_path: "/etc/hosts" }).decision).toBe("deny");
  });
  test("Grep without a path searches cwd: allow inside the project", () => {
    expect(call(snap, "coder", "Grep", { pattern: "x" }).decision).toBe("allow");
    expect(call(snap, "coder", "Grep", { pattern: "x" }, { cwd: ctx.home }).decision).toBe("default");
  });
});

describe("output and snapshot parsing (§3, §2.6)", () => {
  test("the reason never echoes the input", () => {
    const snap = snapshotFor("autonomous");
    for (const r of [bash(snap, "coder", "ls -la /tmp/MARKER-xyz"), call(snap, "coder", "Edit", { file_path: "MARKER-xyz.md" }),
      bash(snap, "coder", "cat MARKER-xyz.env"), bash(snap, "coder", "git push MARKER-xyz")]) {
      expect(r.decision).not.toBe("default");
      expect(r.reason).toStartWith("claude-manager policy:");
      expect(JSON.stringify(r)).not.toContain("MARKER");
    }
  });
  test("parseSnapshot reads v2 and rejects bad JSON, versions and shapes", () => {
    const good = JSON.stringify(snapshotFor("balanced"));
    expect(parseSnapshot(good).matrix.coder!.edit).toBe("allow");
    expect(() => parseSnapshot("{oops")).toThrow();
    for (const bad of [{ version: 1 }, { matrix: [] }, { testCommands: [1] }, { projectDir: 3 }, { compiledBy: 1 }, { delegate: undefined },
      { delegate: { caps: ["sudo"], maxTtlMin: 1 } }, { sleep: { until: "x" } }]) {
      expect(() => parseSnapshot(JSON.stringify({ ...JSON.parse(good), ...bad }))).toThrow(/policy snapshot/);
    }
  });
  test("an own __proto__ row in a tampered snapshot still doesn't resolve", () => {
    const allow = JSON.stringify(Object.fromEntries(CAPABILITIES.map((c) => [c, "allow"])));
    const base = JSON.parse(JSON.stringify(snapshotFor("balanced")));
    const bad = parseSnapshot(JSON.stringify({ ...base, matrix: {} }).replace('"matrix":{}', `"matrix":{"__proto__":${allow}}`));
    expect(call(bad, "__proto__", "Bash", { command: "ls" })).toMatchObject({ row: "unknown", decision: "default" });
  });
  test("the real fs is exported", () => expect(typeof nodePolicyFs.realpath).toBe("function"));
});

const failFs: PolicyFs = {
  realpath: () => { throw new Error("unexpected fs"); }, lexists: () => { throw new Error("unexpected fs"); },
  readText: () => null, listDir: () => { throw new Error("unexpected fs"); }, info: () => null,
};
