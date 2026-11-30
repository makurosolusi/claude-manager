import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { handbackFor } from "../src/commands/hook.handback.ts";
import { capsIn, handbackCaps, handbackReason } from "../src/policy/policy.handback.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { hookEnv, makeSnapshot } from "./hook.fixture.ts";

const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
// test-only: main may push and commit; control asks; delete is blocked.
const snap = (extra: Partial<PolicySnapshot> = {}): PolicySnapshot => {
  const s = makeSnapshot("/tmp/cm-handback-project") as unknown as PolicySnapshot;
  s.matrix.main = { ...s.matrix.main!, push: "allow", git: "allow", test: "allow", shell: "allow", control: "ask", delete: "deny" };
  return { ...s, ...extra };
};
const stop = (msg: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: "Stop", session_id: "s1", last_assistant_message: msg, ...extra });

describe("handbackCaps: trigger + action table", () => {
  test.each([
    ["All tests pass. Should I push to origin?", ["push"]],
    ["Done. Shall I commit and push?", ["push", "git"]],
    ["Do you want me to merge it into main?", ["git"]],
    ["May I run the tests again?", ["test"]],
    ["Please run `bun install` yourself.", ["control", "shell"]],
    ["You can run the script now.", ["shell"]],
    ["Selesai. Boleh saya push ke origin?", ["push"]],
    ["Mau saya merge ke main?", ["git"]],
    ["Apakah saya perlu hapus file lama?", ["delete"]],
    ["Silakan jalankan test-nya.", ["test"]],
    ["Perlu izin untuk commit.", ["git"]],
  ])("%s -> %j", (msg, caps) => {
    expect(handbackCaps(msg)).toEqual(caps as never);
  });

  test("a design question names no action: nothing", () => {
    expect(handbackCaps("Should I use Postgres or SQLite for this?")).toEqual([]);
    expect(handbackCaps("Pushed to origin. Tests are green.")).toEqual([]); // no hand-back phrase
  });

  test("only the end of a long message is read", () => {
    expect(handbackCaps(`Should I push? ${"Lorem ipsum dolor. ".repeat(500)}Done.`)).toEqual([]);
    expect(handbackCaps(`${"Lorem ipsum dolor. ".repeat(5000)}Should I push?`)).toEqual(["push"]);
  });

  test("capsIn: run maps to shell unless a test word is there", () => {
    expect(capsIn("run the build")).toEqual(["shell"]);
    expect(capsIn("run the tests")).toEqual(["test"]);
  });
});

describe("handbackFor: when it blocks", () => {
  const env = { HOME: "/tmp/cm-handback-home", CLAUDE_MANAGER_HOST_SESSION: "h1" }; // test-only: a host manager
  test("every mapped cap Allow -> block naming the caps", () => {
    expect(handbackFor(stop("Shall I commit and push?"), snap(), env)).toEqual({ caps: ["push", "git"], row: "main" });
    expect(handbackReason(["git", "push"])).toBe("claude-manager: git, push are Allow for you in the matrix. Do it now and report the result; don't ask the owner.");
  });
  test("an Ask or Block cap -> no block", () => {
    expect(handbackFor(stop("Should I restart the host?"), snap(), env)).toBeNull();
    expect(handbackFor(stop("Should I push and delete the branch?"), snap(), env)).toBeNull();
  });
  test("a design question -> no block", () => {
    expect(handbackFor(stop("Do you want me to use tabs or spaces?"), snap(), env)).toBeNull();
  });
  test("once per turn: stop_hook_active -> no block", () => {
    expect(handbackFor(stop("Should I push?", { stop_hook_active: true }), snap(), env)).toBeNull();
  });
  test("flag off -> no block", () => {
    expect(handbackFor(stop("Should I push?"), snap({ handbackGuard: false }), env)).toBeNull();
  });
  test("a worker never", () => {
    expect(handbackFor(stop("Should I push?", { agent_id: "a1", agent_type: "coder" }), snap(), env)).toBeNull();
  });
  test("r151: a plain main session is never pushed back; only a manager (agent_type, --main agent or host) is", () => {
    const plain = { HOME: env.HOME };
    expect(handbackFor(stop("Mau saya ubah file config-nya juga?"), snap(), plain)).toBeNull();
    expect(handbackFor(stop("Should I push this to main?"), snap(), plain)).toBeNull();
    const s = { ...snap(), mainUsesAgentRow: false };
    expect(handbackFor(stop("Should I push this to main?", { agent_type: "manager" }), s, plain)?.caps).toEqual(["push"]);
    expect(handbackFor(stop("Should I push this to main?", { agent_type: "lead" }), s, plain, new Date(), "lead")?.caps).toEqual(["push"]);
    expect(handbackFor(stop("Should I push this to main?", { agent_type: "lead" }), s, plain)).toBeNull();
  });
  test("r151: a real choice or a step waiting on the owner -> no block", () => {
    expect(handbackFor(stop("Should I write a migration for the new column, or do you prefer a different design?"), snap(), env)).toBeNull();
    expect(handbackFor(stop("Should I retry the deploy once you rotate the token?"), snap(), env)).toBeNull();
    expect(handbackFor(stop("Mau saya push sekarang atau setelah Anda review?"), snap(), env)).toBeNull();
    expect(handbackFor(stop("Which branch should I push to?"), snap(), env)).toBeNull();
  });
  test.each([
    "Should I push to main or wait for CI?", "Should I push now, or do you prefer a PR?", "Which branch should I push?", "Can I push once you rotate the token?",
    "Should I push to main? Or wait for CI?", "Should I push to main? Which branch do you want?", "Should I push A/B: main vs release?", "Should I push this? 1) main 2) staging",
    "Do you want me to delete the production database?", "Should I push when you have approved the copy?", "Should I release 2.2.0 before you rotate the token?",
    "Two options:\nA. push now\nB. wait\nShould I push?", "Mau saya push sekarang? Atau tunggu CI?",
    "Two options:\n\n1. main\n2. staging\n\nShould I push?", "Next steps:\n\n- push now\n- open a PR\n\nShould I push?", "Mau saya push kalau CI hijau?", "Boleh saya push setelah review?",
    "Mau saya push sebelum rapat?", "Ready. Want me to tag a release?", "Should I publish it?", "Shall I deploy?", "The release is built. Should I push?", "Should I push until CI is green?",
    "Do you want me to delete the old file?",
  ])("r157: the owner decides -> no block: %s", (m) => {
    const s = snap();
    s.matrix.main = { ...s.matrix.main!, control: "allow", delete: "allow" };
    expect(handbackFor(stop(m), s, env)).toBeNull();
  });
  test.each([
    "Should I push this to main?", "Done.\n\n- tests pass\n- docs match\n\nShould I push this to main?", "Let me know if you want me to push.",
    "Pick one: a or b.\n\nThat was settled.\n\nShould I push this to main?",
  ])("r157: a plain hand-back still blocks: %s", (m) => expect(handbackFor(stop(m), snap(), env)?.caps).toEqual(["push"]));
  test("the manager row is read like decide does (mainUsesAgentRow)", () => {
    const s = snap();
    s.matrix.manager = { ...s.matrix.main!, push: "ask" };
    expect(handbackFor(stop("Should I push?", { agent_type: "manager" }), s, env)).toBeNull();
    expect(handbackFor(stop("Should I push?", { agent_type: "manager" }), { ...s, mainUsesAgentRow: false }, env)?.caps).toEqual(["push"]);
  });
});

describe("hook handback (subprocess)", () => {
  test("prints the Stop block JSON once and audits handback:<caps>", async () => {
    const e = hookEnv(false);
    try {
      mkdirSync(e.app, { recursive: true });
      writeFileSync(join(e.app, "policy.compiled.json"), JSON.stringify(snap({ projectDir: e.project })));
      const run = async (stdin: unknown) => {
        const proc = Bun.spawn([process.execPath, CLI, "hook", "handback"], { env: { ...e.env, CLAUDE_MANAGER_HOST_SESSION: "h1" }, stdin: new Blob([JSON.stringify(stdin)]), stdout: "pipe", stderr: "pipe" });
        const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
        return { stdout, code };
      };
      const first = await run(stop("Tests green. Should I push?", { cwd: e.project }));
      expect(first.code).toBe(0);
      expect(JSON.parse(first.stdout)).toEqual({ decision: "block", reason: handbackReason(["push"]) });
      const again = await run(stop("Tests green. Should I push?", { cwd: e.project, stop_hook_active: true }));
      expect(again.stdout).toBe("");
      // Over the 256 KB cap the guard is skipped (never a block, never a wait).
      const huge = await run(stop(`${"x".repeat(300 * 1024)} Should I push?`, { cwd: e.project }));
      expect(huge).toEqual({ stdout: "", code: 0 });
      const lines = e.auditLines().map((l) => JSON.parse(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ role: "main", tool: "Stop", cap: "push", decision: "block", rule: "handback:push" });
    } finally {
      e.cleanup();
    }
  });
});
