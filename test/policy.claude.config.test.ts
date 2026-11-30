import { describe, expect, test } from "bun:test";
import { isHostControl } from "../src/policy/policy.bash.ts";
import { isDashboardUrl } from "../src/policy/policy.bash.claudecfg.ts";
import { useProject } from "./policy.eval.fixture.ts";

const { ctx } = useProject();

/** Shell text that touches the `control` cap. */
const CONTROL = [
  // config files as whole path tokens
  "cat ~/.claude/settings.json", "jq . > ~/.claude/settings.json", "cat ./.claude/settings.local.json", "cat /x/.mcp.json",
  "cat .mcp.json", "cat \".claude/settings.json\"", "cat '.CLAUDE/Settings.json'", "sed -i s/a/b/ .claude/settings.json", "echo x >> .envrc",
  // dot segments
  "cp x .claude//settings.json", "cp x ./.claude/./settings.json", "cp x .claude/agents/../settings.json", "cp x --to=.claude/a/../settings.json",
  // claude plugin / mcp / config mutations through launchers, and purge
  "claude plugin install x@y", "claude plugins uninstall x", "claude mcp add s -- cmd", "claude mcp remove s", "claude plugin marketplace add o/r",
  "npx @anthropic-ai/claude-code mcp add s -- cmd", "bun x claude plugin install x", "FOO=1 claude mcp add s -- c", "echo hi; claude mcp remove s",
  "claude config set -g theme dark", "claude purge", "claude project purge /x",
  // the dashboard token and API
  "curl http://127.0.0.1:5757/api/session", "curl -H x-cm-token:abc http://h/x", "curl localhost:5757/api/claude/settings", "curl -s http://[::1]:5757/api",
  // the app dir, the host socket and mutating claude-manager calls
  "cat ~/.claude-manager/config.json", "ls $HOME/.claude-manager", "cd .claude-manager/host", "nc -U /x/host.sock",
  // a bare app-dir word: `cd .claude-manager` makes later relative paths app-dir paths, so any mention counts (fails safe)
  // (a grep pattern or echo text naming it is data: see PLAIN; a grep file operand is a path)
  "cd .claude-manager", "grep -rn x .claude-manager", "grep -rn .claude-manager .claude-manager",
  "claude-manager host stop", "claude-manager policy set coder push allow", "sudo claude-manager sleep on", "echo claude-manager host stop | bash",
];
const PLAIN = [
  "grep settings README.md", "cat package.json", "ls .claude", "bun test", "claude -p hi", "claude --resume x", "claude plugin list --json",
  "claude mcp list", "cat settings.json", "cat my.mcp.json.bak", "cat .claude/settings.json.bak", "echo claude plugin install x",
  "cp x .claude/agents/y.md", "rm -rf .claude", "cp -r /tmp/e/.claude .", "cat ~/.claude/CLAUDE.md", "claude config get theme",
  "ls .claude-manager-x", "cat docs/claude-manager.md", "claude-manager doctor", "claude-manager policy show",
  "claude-manager workers --json", "echo claude-manager host stop", "cat host.socket.test.ts", "curl https://example.com/api", "cat src/api/x.ts",
  "pkill -f bun", "curl --resolve x:80:127.0.0.1 http://x/api", "grep -rn .claude-manager src", "echo .claude-manager",
];

describe("control in shell text", () => {
  test("every control form matches", () => {
    for (const c of CONTROL) expect([c, isHostControl(c)]).toEqual([c, true]);
  });
  test("look-alikes, the .claude dir and plain readers do not", () => {
    for (const c of PLAIN) expect([c, isHostControl(c)]).toEqual([c, false]);
  });
  test("an app dir without `.claude-manager` in its name is matched as a path, through dot segments too", () => {
    const saved = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = `${ctx.root}/cmstate`;
    try {
      for (const c of [`cat ${ctx.root}/cmstate/config.json`, `cat ${ctx.root}//cmstate/x`, `cat ${ctx.root}/a/../cmstate`]) {
        expect([c, isHostControl(c)]).toEqual([c, true]);
      }
      expect(isHostControl(`cat ${ctx.root}/cmstate2/x`)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
      else process.env.CLAUDE_MANAGER_HOME = saved;
    }
  });
  test("an 80 KB nested dot-segment token is fast", () => {
    const command = `cp y ${"a/".repeat(13_000)}${"../".repeat(13_000)}x`;
    const t0 = performance.now();
    isHostControl(command);
    expect(performance.now() - t0).toBeLessThan(20);
  });
});

describe("isDashboardUrl", () => {
  test("loopback /api URLs, however spelt", () => {
    for (const u of ["http://127.0.0.1:5757/api/x", "localhost:5757/api", "http://2130706433:5757/api/x", "http://[::1]/api", "http://127.0.0.1//%61pi/x"]) {
      expect([u, isDashboardUrl(u)]).toEqual([u, true]);
    }
    for (const u of ["https://example.com/api", "http://127.0.0.1:5757/", "http://127.0.0.1/apix", "not a url ::"]) expect([u, isDashboardUrl(u)]).toEqual([u, false]);
  });
});
