import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TESTER_PROMPT } from "../src/roles/prompts/tester.prompt.ts";
import { outOfBandIn, outOfBandResult } from "../src/policy/browser.outofband.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";

const CLI = ["bun", join(import.meta.dir, "../src/cli.ts")];
const bash = (command: string, over: Record<string, unknown> = {}) => ({ session_id: "s-1", agent_id: "a-1", agent_type: "tester", tool_name: "Bash", tool_input: { command }, ...over });

// Each way an agent opens a browser outside `claude-manager browser`.
const FLAGGED: [string, string, string][] = [
  ["agent-browser open https://example.com", "agent-browser", "browser open <url>"],
  ["agent-browser --session x snapshot", "agent-browser", "browser open"],
  ["/Users/me/.claude-manager/browser/bin/agent-browser-0.45.1 click @e1", "agent-browser", "browser click …"],
  ["npx agent-browser snapshot", "agent-browser", "browser snapshot …"],
  ["cd app && AB=1 agent-browser snapshot", "agent-browser", "browser snapshot …"],
  ["npx playwright open https://example.com", "playwright", "browser open"],
  ["bunx playwright screenshot https://example.com out.png", "playwright", "browser open"],
  ["npx -y playwright codegen example.com", "playwright", "browser open"],
  ["npx @playwright/test pdf https://example.com", "playwright", "browser open"],
  ["pnpm dlx playwright codegen", "playwright", "browser open"],
  ["npm exec playwright -- open example.com", "playwright", "browser open"],
  ["yarn playwright screenshot example.com a.png", "playwright", "browser open"],
  ["bash -c 'npx playwright open example.com'", "playwright", "browser open"],
  [`node -e "const { chromium } = require('playwright'); chromium.launch()"`, "playwright-script", "browser open"],
  [`bun -e "import { chromium } from 'playwright'; await chromium.launch()"`, "playwright-script", "browser open"],
  ["node --input-type=module <<'EOF'\nimport { chromium } from 'playwright-core';\nawait chromium.launch();\nEOF", "playwright-script", "browser open"],
  [`python3 -c "from playwright.sync_api import sync_playwright"`, "playwright-script", "browser open"],
  ['"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222', "chrome-debug-port", "browser open"],
  ["chromium --headless --remote-debugging-port=0 https://example.com", "chrome-debug-port", "browser open"],
  ["google-chrome-stable --remote-debugging-pipe", "chrome-debug-port", "browser open"],
  ["open -a 'Google Chrome' --args --remote-debugging-port=9222", "chrome-debug-port", "browser open"],
];

// Ours, or not a browser at all.
const OURS = [
  "claude-manager browser open https://example.com --task 'agent-browser check'",
  "claude-manager browser snapshot",
  "/Users/me/.claude-manager/bin/claude-manager browser click @e1",
  "grep -rn playwright src",
  'echo "npx playwright test"',
  "npm install --save-dev playwright",
  "bun add playwright",
  "npx playwright install chromium",
  "npx playwright --version",
  "cat docs/agent-browser.md",
  "node build.js",
  "bun test test/browser.audit.test.ts",
  "git commit -m 'drop the playwright dependency'",
];

describe("outOfBandResult: Bash forms", () => {
  for (const [command, form, instead] of FLAGGED) {
    test(`flags ${form}: ${command.split("\n")[0]!.slice(0, 60)}`, () => {
      const r = outOfBandResult(bash(command))!;
      expect(r).toMatchObject({ decision: "deny", cap: null, rule: `browser:outofband:${form}`, row: "tester" });
      expect(r.reason).toContain("claude-manager browser");
      expect(r.reason).toContain(instead);
      expect(r.reason).toContain("logged");
    });
  }

  for (const command of OURS) {
    test(`does not flag: ${command.slice(0, 60)}`, () => {
      expect(outOfBandResult(bash(command))).toBeNull();
      expect(outOfBandResult(bash(command, { tool_name: "Monitor" }))).toBeNull();
    });
  }

  test("the equivalent names the verb the agent used, and keeps the redirect plain", () => {
    expect(outOfBandResult(bash("agent-browser click @e3"))!.reason).toContain("browser click …");
    expect(outOfBandResult(bash("agent-browser open https://x.com"))!.reason).toContain("browser open <url> --task");
    const text = outOfBandResult(bash("agent-browser click @e3"))!.reason;
    expect(text).not.toContain("@e3");
  });

  test("Monitor and PowerShell are read like Bash; other tools are left alone", () => {
    expect(outOfBandResult(bash("npx playwright codegen", { tool_name: "Monitor" }))!.decision).toBe("deny");
    expect(outOfBandResult(bash("npx playwright codegen", { tool_name: "PowerShell" }))!.decision).toBe("deny");
    expect(outOfBandResult({ tool_name: "Read", tool_input: { file_path: "/x/playwright.config.ts" } })).toBeNull();
    expect(outOfBandResult({ tool_name: "Write", tool_input: { file_path: "a.ts", content: "import 'playwright'" } })).toBeNull();
  });

  test("a command with none of the marker words is not parsed at all", () => {
    expect(outOfBandIn("ls -la && git status")).toBeNull();
  });
});

// A project's own Playwright test run: allowed, flagged, with a note pointing at `claude-manager browser` for ad-hoc browsing.
const TEST_RUNS: [string, string][] = [
  ["npx playwright test", "playwright-test"],
  ["bunx playwright test e2e/login.spec.ts --headed", "playwright-test"],
  ["bun x playwright test", "playwright-test"],
  ["npx -y playwright test --project=chromium", "playwright-test"],
  ["npx @playwright/test test", "playwright-test"],
  ["pnpm dlx playwright test", "playwright-test"],
  ["npm exec playwright -- test", "playwright-test"],
  ["yarn playwright test", "playwright-test"],
  ["bash -c 'npx playwright test'", "playwright-test"],
  ["npx playwright show-report", "playwright-test"],
  ["node e2e/run.mjs # import 'playwright'", "playwright-test-script"],
  ["bun tests/browser/smoke.ts # import { chromium } from 'playwright'", "playwright-test-script"],
  ["bun test e2e/login.spec.ts # import { test } from '@playwright/test'", "playwright-test-script"],
];

describe("outOfBandResult: the project's own Playwright test run", () => {
  for (const [command, form] of TEST_RUNS) {
    test(`allowed, flagged and noted: ${command.slice(0, 60)}`, () => {
      const r = outOfBandResult(bash(command))!;
      expect(r).toMatchObject({ decision: "default", notice: true, rule: `browser:outofband:${form}`, row: "tester" });
      expect(r.reason).toContain("allowed");
      expect(r.reason).toContain("browser open <url>");
    });
  }

  test("a one-off script is still ad-hoc browsing even if it names a tests folder", () => {
    for (const command of [
      `node -e "require('playwright'); require('./e2e/x')"`,
      "bun -e \"import { chromium } from 'playwright'\" tests/x.ts",
      "node <<'EOF'\nimport 'playwright'; // tests/\nEOF",
      "node /tmp/shot.mjs # import { chromium } from 'playwright'",
    ]) expect(outOfBandResult(bash(command))).toMatchObject({ decision: "deny", rule: "browser:outofband:playwright-script" });
  });
});

test("a script handed to a shell is judged as typed directly", () => {
  const fed = (body: string, to = "bash") => `${to} <<'E'\n${body}\nE`;
  const rule = (command: string) => outOfBandResult(bash(command))?.rule ?? null;
  for (const [command, form] of [...FLAGGED, ...TEST_RUNS]) {
    expect([command, rule(fed(command))]).toEqual([command, `browser:outofband:${form}`]);
    for (const to of ["cat > x.md", "git commit -F -"]) expect([to, command, rule(fed(command, to))]).toEqual([to, command, null]);
  }
  for (const command of [...OURS, "bun test\ngit status # playwright"]) expect([command, rule(fed(command))]).toEqual([command, null]);
  for (const command of ["bash <<< 'npx playwright codegen'", "trap 'npx playwright codegen' EXIT", "find . -name x -exec npx playwright codegen {} \\;", `${fed("npx playwright test")}\nnpx playwright codegen`]) expect([command, rule(command)]).toEqual([command, "browser:outofband:playwright"]);
});

test("the tester role names the tool and refuses the direct ones", () => {
  expect(TESTER_PROMPT).toContain("claude-manager browser");
  expect(TESTER_PROMPT).toContain("claude-manager guide browser");
  expect(TESTER_PROMPT).toContain("never agent-browser, Playwright or Chrome directly");
  expect(TESTER_PROMPT).toContain("never ~/Pictures");
});

describe("outOfBandResult: Playwright MCP", () => {
  test("flags every mcp__playwright tool and names the equivalent where it is obvious", () => {
    const nav = outOfBandResult({ tool_name: "mcp__playwright__browser_navigate", tool_input: { url: "https://example.com" } })!;
    expect(nav).toMatchObject({ decision: "deny", rule: "browser:outofband:playwright-mcp" });
    expect(nav.reason).toContain("browser open <url>");
    expect(outOfBandResult({ tool_name: "mcp__playwright__browser_snapshot", tool_input: {} })!.reason).toContain("browser snapshot");
    expect(outOfBandResult({ tool_name: "mcp__playwright__browser_click", tool_input: {} })!.reason).toContain("browser click <ref>");
    expect(outOfBandResult({ tool_name: "mcp__plugin_playwright_playwright__browser_take_screenshot", tool_input: {} })!.reason).toContain("browser shot");
    expect(outOfBandResult({ tool_name: "mcp__playwright__browser_something_new", tool_input: {} })!.reason).toContain("browser open");
  });

  test("other MCP servers are not flagged", () => {
    expect(outOfBandResult({ tool_name: "mcp__cm__app_change", tool_input: {} })).toBeNull();
    expect(outOfBandResult({ tool_name: "mcp__github__create_issue", tool_input: {} })).toBeNull();
  });
});

describe("hook pre-tool-use end to end", () => {
  let e: ReturnType<typeof hookEnv>;
  afterEach(() => e.cleanup());

  test("a direct agent-browser call is denied with the redirect and leaves one flagged audit row; the agent's own claude-manager browser call is not touched", async () => {
    e = hookEnv();
    const bad = await runHookProc(CLI, e.env, JSON.stringify({ ...bash("agent-browser open https://example.com/pay?token=SECRET99"), cwd: e.project }));
    const out = JSON.parse(bad.stdout).hookSpecificOutput;
    expect(out).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(out.permissionDecisionReason).toContain("browser open <url>");
    const rows = e.auditLines().map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decision: "deny", rule: "browser:outofband:agent-browser", tool: "Bash", role: "tester" });
    expect(e.auditLines().join()).not.toContain("SECRET99");

    const ours = await runHookProc(CLI, e.env, JSON.stringify({ ...bash("claude-manager browser open https://example.com"), cwd: e.project }));
    expect(ours.stdout).not.toContain("opens a browser the owner cannot see");
    expect(e.auditLines().map((l) => JSON.parse(l).rule).filter((r: string) => r.startsWith("browser:outofband"))).toEqual(["browser:outofband:agent-browser"]);
  });

  test("a Playwright test run is not denied: the call goes on with a note and one flagged notice row", async () => {
    e = hookEnv();
    const r = await runHookProc(CLI, e.env, JSON.stringify({ ...bash("npx playwright test e2e/a.spec.ts"), cwd: e.project }));
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    expect(out.permissionDecision).toBeUndefined();
    expect(out.additionalContext).toContain("claude-manager browser");
    expect(out.additionalContext).toContain("allowed");
    const rows = e.auditLines().map((l) => JSON.parse(l)).filter((l) => l.rule.startsWith("browser:outofband"));
    expect(rows).toMatchObject([{ decision: "notice", rule: "browser:outofband:playwright-test", tool: "Bash", role: "tester" }]);
    // The note for the detected-browser scan: who ran it, from the hook's parent process.
    const notes = readFileSync(join(e.app, "browser", "seen", "notes.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(notes).toMatchObject([{ session: "s-1", agentType: "tester", cwd: e.project, ppid: expect.any(Number) }]);
  });

  test("a denied browser call leaves no note", async () => {
    e = hookEnv();
    await runHookProc(CLI, e.env, JSON.stringify({ ...bash("agent-browser open https://example.com"), cwd: e.project }));
    expect(existsSync(join(e.app, "browser", "seen", "notes.jsonl"))).toBe(false);
  });

  test("the Playwright MCP tool is denied and logged the same way", async () => {
    e = hookEnv();
    const r = await runHookProc(CLI, e.env, JSON.stringify({ session_id: "s-1", agent_id: "a-1", agent_type: "tester", tool_name: "mcp__playwright__browser_navigate", tool_input: { url: "https://x.com" }, cwd: e.project }));
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(e.auditLines().map((l) => JSON.parse(l)).map((l) => [l.rule, l.tool])).toEqual([["browser:outofband:playwright-mcp", "mcp__playwright"]]);
  });
});
