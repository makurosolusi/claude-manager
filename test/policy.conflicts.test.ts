import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRules } from "../src/commands/doctor.rules.ts";
import { handleLifecycle } from "../src/commands/hook.lifecycle.ts";
import { saveConfig, loadConfig } from "../src/config/config.store.ts";
import { compileSnapshot } from "../src/policy/policy.compile.ts";
import { CONFLICT_CONTEXT_MAX_CHARS, conflictContext, findConflicts, managerRow, ruleFiles } from "../src/policy/policy.conflicts.ts";
import { scanText } from "../src/policy/policy.conflicts.scan.ts";
import { ownerConflicts } from "../src/policy/policy.conflicts.owner.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { routePolicyRead } from "../src/server/policy.api.ts";
import { baseConfig, policyConfig } from "./policy.eval.fixture.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { makeSnapshot } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SID = "11111111-2222-4333-8444-555555555555";

// test-only: fixture rule files in the owner's two languages.
const USER_MD = [
  "# Global rules",
  "- **Deploy/push:** jangan deploy/publish/`git push` kecuali diperintah di pesan yang sa…",
  "- Browser automation: don't open a browser unless asked.",
  "```sh",
  "git push --force # never",
  "```",
  "- Write tests for every feature.",
].join("\n");
const PROJECT_MD = ["Branch first. Don't merge to main; wait for approval.", "You may delete build output without asking."].join("\n");

const snap = (cells: Record<string, string>): PolicySnapshot => {
  const s = makeSnapshot("/p") as unknown as PolicySnapshot;
  s.matrix.main = { ...s.matrix.main!, ...cells } as never;
  return s;
};

function files() {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "cm-conf-proj-")));
  mkdirSync(ctx.claude, { recursive: true });
  writeFileSync(join(ctx.claude, "CLAUDE.md"), USER_MD);
  writeFileSync(join(project, "CLAUDE.md"), PROJECT_MD);
  return project;
}

describe("conflict scanner", () => {
  test("scanText finds restrictions, grants and browser rules; skips headings and code fences", () => {
    const hits = scanText(USER_MD);
    expect(hits.map((h) => [h.line, h.kind, h.caps])).toEqual([[2, "restricts", ["push"]], [3, "browser", ["web"]]]);
    expect(hits[0]!.quote).toBe("Deploy/push: jangan deploy/publish/git push kecuali diperintah di pesan yang sa…");
  });

  test("push and git Allow, delete Block: three conflicts plus the browser note", () => {
    const project = files();
    const out = findConflicts(snap({ push: "allow", git: "allow", delete: "deny", web: "allow" }), "main", ruleFiles(project));
    expect(out.map(({ file, line, cap, cell, info }) => ({ file, line, cap, cell, info }))).toEqual([
      { file: "~/.claude/CLAUDE.md", line: 2, cap: "push", cell: "allow", info: undefined },
      { file: "~/.claude/CLAUDE.md", line: 3, cap: "web", cell: "allow", info: true },
      { file: join(project, "CLAUDE.md"), line: 1, cap: "git", cell: "allow", info: undefined },
      { file: join(project, "CLAUDE.md"), line: 2, cap: "delete", cell: "deny", info: undefined },
    ]);
  });

  test("a matrix that agrees: nothing", () => {
    const project = files();
    expect(findConflicts(snap({ push: "ask", git: "ask", delete: "ask", web: "ask" }), "main", ruleFiles(project))).toEqual([]);
  });

  test("managerRow: the manager row when the main session uses it", () => {
    const s = snap({});
    expect(managerRow(s)).toBe("main");
    s.matrix.manager = { ...s.matrix.main! };
    expect(managerRow(s)).toBe("manager");
    expect(managerRow({ ...s, mainUsesAgentRow: false })).toBe("main");
  });
});

describe("session-start block", () => {
  test("content names quote, file:line and cell; info lines left out; at most 600 chars", () => {
    const project = files();
    const text = conflictContext(findConflicts(snap({ push: "allow", git: "allow", delete: "deny", web: "allow" }), "main", ruleFiles(project)));
    expect(text).toStartWith("Your CLAUDE.md says 'Deploy/push: jangan deploy/publish/git push kecuali diperin…' (~/.claude/CLAUDE.md:2); the matrix gives you push: Allow.");
    expect(text).toContain("The matrix only settles whether an action is permitted; every other CLAUDE.md rule");
    expect(text).toEndWith("Allow is not an instruction to act.");
    expect(text).not.toContain("follow it");
    expect(text).not.toContain("web:");
    expect(text.length).toBeLessThanOrEqual(CONFLICT_CONTEXT_MAX_CHARS);
    const many = Array.from({ length: 40 }, (_, i) => ({ file: "~/x.md", line: i, quote: "q".repeat(70), cap: "push" as const, cell: "allow" as const }));
    expect(conflictContext(many).length).toBeLessThanOrEqual(CONFLICT_CONTEXT_MAX_CHARS);
    expect(conflictContext([])).toBe("");
  });

  test("a manager's SessionStart context carries the block; a plain session does not", () => {
    const project = files();
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(policySnapshotPath(), JSON.stringify(snap({ push: "allow" })));
    const input = { session_id: SID, transcript_path: `/p/${SID}.jsonl`, cwd: project, agent_type: "manager" };
    const out = JSON.parse(handleLifecycle("session-start", input, { CLAUDE_PROJECT_DIR: project }, {}));
    expect(out.hookSpecificOutput.additionalContext).toContain("the matrix gives you push: Allow");
    expect(handleLifecycle("session-start", { ...input, agent_type: undefined }, { CLAUDE_PROJECT_DIR: project }, {})).toBe("");
  });
});

describe("doctor and API", () => {
  const config = () => ({ ...baseConfig(), policy: { ...policyConfig("autonomous", { main: { push: "allow", git: "allow" } }), mainUsesAgentRow: false } });

  test("doctor: one warn per conflict with the Fix, ok when they agree", () => {
    const project = files();
    const c = config();
    const checks = checkRules(c, findConflicts(compileSnapshot(c), "main", ruleFiles(project)));
    const warns = checks.filter((x) => x.ok === "warn");
    expect(warns.length).toBeGreaterThanOrEqual(2);
    expect(warns[0]!.label).toBe("~/.claude/CLAUDE.md:2 says 'Deploy/push: jangan deploy/publish/git push kecuali diperintah di pesan yang sa…'; the matrix gives the manager push: Allow. Fix: edit the line (the steward can do it) or change the matrix cell");
    expect(checkRules(c, [])).toEqual([{ ok: true, label: "your CLAUDE.md files agree with the matrix" }]);
    expect(checkRules(baseConfig())).toEqual([{ ok: true, label: "no policy set up, nothing to compare" }]);
  });

  test("GET /api/policy/conflicts -> [{file, line, quote, cap, cell}]", async () => {
    const project = files();
    const c = { ...config(), policy: { ...config().policy, scope: "project" as const, projectDir: project } };
    await saveConfig(c);
    expect(ownerConflicts(await loadConfig()).length).toBeGreaterThan(0);
    const res = await routePolicyRead(null as never, new URL("http://x/api/policy/conflicts"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>[];
    expect(body[0]).toEqual({ file: "~/.claude/CLAUDE.md", line: 2, quote: expect.any(String), cap: "push", cell: "allow" });
    expect(body.some((b) => b.file === join(project, "CLAUDE.md") && b.cap === "git")).toBe(true);
    setPrivacy(true);
    try {
      const hidden = (await (await routePolicyRead(null as never, new URL("http://x/api/policy/conflicts"))).json()) as Record<string, unknown>[];
      expect(hidden).toHaveLength(body.length);
      expect(hidden.every((b) => b.quote === "")).toBe(true);
      expect(hidden[0]!.file).toBe("~/.claude/CLAUDE.md");
      expect(hidden.every((b) => b.file === "[path]" || String(b.file).startsWith("~"))).toBe(true);
    } finally {
      setPrivacy(false);
    }
  });
});
