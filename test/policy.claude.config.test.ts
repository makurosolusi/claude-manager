import { describe, expect, test } from "bun:test";
import { DEFAULT_DELEGATE_CAPS } from "../src/policy/policy.delegation.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isHostControl } from "../src/policy/policy.bash.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, call } = useProject();
const MGR = "mgr-1"; // test-only manager session id
const loose = () => snapshotFor("autonomous", { coder: { shell: "allow" }, main: { shell: "allow" } }, { delegate: { enabled: true, caps: [...DEFAULT_DELEGATE_CAPS] } });

const HOST = [
  // rule 1: config files as whole path tokens
  "cat ~/.claude/settings.json", "jq . > ~/.claude/settings.json", "cat ./.claude/settings.local.json", "cat /x/.mcp.json",
  "cat .mcp.json", "cat ~/.claude.json", "cat \".claude/settings.json\"", "cat '.CLAUDE/Settings.json'", "ls /etc/claude-code/managed-settings.json",
  "ls /etc/claude-code/managed-settings.d/", "cat $HOME/.claude/settings.json; echo", "sed -i s/a/b/ .claude/settings.json",
  // rule 2: claude plugin / mcp mutations through the launcher handling
  "claude plugin install x@y", "claude plugins uninstall x", "claude mcp add s -- cmd", "claude mcp remove s", "claude plugin marketplace add o/r",
  "claude plugin enable x", "claude plugin disable x", "claude plugin update x", "claude mcp add-json s {}", "claude mcp add-from-claude-desktop",
  "claude mcp reset-project-choices", "claude plugin prune", "claude plugin configure x",
  "npx @anthropic-ai/claude-code mcp add s -- cmd", "bunx @anthropic-ai/claude-code plugin install x", "bun x claude plugin install x",
  "pnpm dlx @anthropic-ai/claude-code mcp remove s", "npm exec -- claude plugin install x", "node /a/@anthropic-ai/claude-code/cli.js mcp add s -- c",
  "FOO=1 claude mcp add s -- c", "env A=1 claude plugin install x", "/usr/local/bin/claude plugin install x", "echo hi; claude mcp remove s",
  // rule 3: the dashboard token
  "curl http://127.0.0.1:5757/api/session", "curl -H x-cm-token:abc http://h/api/x", "echo X-CM-Token",
];
const PLAIN = [
  "grep settings README.md", "cat package.json", "ls .claude", "bun test", "claude -p hi", "claude plugin list --json", "claude mcp list",
  "echo .claude.jsonl", "cat settings.json", "claude plugin validate ./p", "claude mcp get s", "cat my.mcp.json.bak", "cat .mcp.jsonc",
  "echo claude plugin install x", "grep claude docs/mcp.md", "cat .claude/settings.json.bak",
];

describe("claude config as host control", () => {
  test("every rule matches", () => {
    for (const c of HOST) expect([c, isHostControl(c)]).toEqual([c, true]);
  });
  test("look-alikes stay allowed", () => {
    for (const c of PLAIN) expect([c, isHostControl(c)]).toEqual([c, false]);
  });
  test("a worker is denied (jq into settings, cat .mcp.json), main asks", () => {
    for (const command of ["jq . > ~/.claude/settings.json", "cat .mcp.json", "claude plugin install x"]) {
      const r = call(loose(), "coder", "Bash", { command });
      expect([command, r.decision]).toEqual([command, "deny"]);
    }
    const r = decide({ tool_name: "Bash", tool_input: { command: "curl http://127.0.0.1:5757/api/session" }, cwd: ctx.project, session_id: MGR }, loose(), nodePolicyFs, { HOME: ctx.home });
    expect(r.decision).toBe("ask");
  });
});
