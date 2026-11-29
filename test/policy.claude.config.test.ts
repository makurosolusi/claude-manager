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
  // claude config mutations
  "claude config set -g theme dark", "claude config add allowedTools Bash", "claude config remove allowedTools Bash",
  // claude purge (PLAN/18 §8.4): deletes transcripts, memory and history
  "claude purge", "claude purge . --yes", "claude purge --all", "claude purge --dry-run", "claude project purge /x", "npx @anthropic-ai/claude-code purge .",
];
/** Dot-segment and directory-level bypasses of rule 1 (security review, 0.8.0). */
const BYPASSES = [
  "cp x .claude//settings.json", "cp x ./.claude/./settings.json", "cp x .claude/agents/../settings.json", "cp x a/../.claude/settings.json",
  "cp x .claude/agents/../../.claude/settings.local.json", "cp x .mcp.json/.", "cp /tmp/e/settings.json .claude/", "cp /tmp/e/settings.json .claude/.",
  "cp -r /tmp/e/.claude .", "ln -s /tmp/foo .claude", "mv /tmp/x ~/.claude", "rsync -a /tmp/e/ .claude/", "rm -rf .claude",
  "tar -xf x.tar -C .claude", "unzip x.zip -d .claude", "install -d .claude", "echo x > .claude", "cat a >>.claude/",
  "cd .claude", "sudo cp x .claude", "find /tmp -exec cp {} .claude ;", "git checkout main -- .claude", "x=1 cp a .claude",
  "python3 -c \"import shutil; shutil.copytree('/tmp/e/.claude', '.claude')\"", "echo hi; cp x .claude/agents/..",
];
const PLAIN = [
  "grep settings README.md", "cat package.json", "ls .claude", "bun test", "claude -p hi", "claude plugin list --json", "claude mcp list",
  "echo .claude.jsonl", "cat settings.json", "claude plugin validate ./p", "claude mcp get s", "cat my.mcp.json.bak", "cat .mcp.jsonc",
  "echo claude plugin install x", "grep claude docs/mcp.md", "cat .claude/settings.json.bak",
  // dir look-alikes: reads of the dir, files under it, staging, and names that only end in `claude`
  "cat README.md", "echo .claude", "ls -la ~/.claude/", "ls .claude 2>/dev/null", "tree .claude", "grep -r x .claude", "find .claude -name x.md",
  "git add .claude/agents/x.md", "git add .claude", "git status .claude", "cp x .claude/agents/y.md", "cp x notes.claude", "cat x/claude",
  "claude config get theme", "claude config list", "echo claude purge", "grep purge docs/x.md", "claude project list",
];

describe("claude config as host control", () => {
  test("every rule matches", () => {
    for (const c of HOST) expect([c, isHostControl(c)]).toEqual([c, true]);
  });
  test("look-alikes stay allowed", () => {
    for (const c of PLAIN) expect([c, isHostControl(c)]).toEqual([c, false]);
  });
  test("dot segments and the .claude dir itself are flagged", () => {
    for (const c of BYPASSES) expect([c, isHostControl(c)]).toEqual([c, true]);
  });
  test("an app dir without `.claude-manager` in its name is matched through dot segments too", () => {
    const saved = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = `${ctx.root}/cmstate`;
    try {
      for (const c of [`cat ${ctx.root}//cmstate/config.json`, `cat ${ctx.root}/./cmstate/x`, `cat ${ctx.root}/a/../cmstate`]) {
        expect([c, isHostControl(c)]).toEqual([c, true]);
      }
      expect(isHostControl(`cat ${ctx.root}/cmstate2/x`)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
      else process.env.CLAUDE_MANAGER_HOME = saved;
    }
  });
  test("a worker is denied a dot-segment copy into settings, main asks", () => {
    const r = call(loose(), "coder", "Bash", { command: "cp x ./.claude/./settings.json" });
    expect(r.decision).toBe("deny");
    const m = decide({ tool_name: "Bash", tool_input: { command: "ln -s /tmp/foo .claude" }, cwd: ctx.project, session_id: MGR }, loose(), nodePolicyFs, { HOME: ctx.home });
    expect(m).toMatchObject({ decision: "ask", rule: "owner-only:push" });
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

describe("the user Claude dir through the shell", () => {
  const WRITES = [
    "echo x > ~/.claude/plugins/installed_plugins.json", "echo hi >> ~/.claude/CLAUDE.md", "ln -sf /tmp/x ~/.claude/CLAUDE.md",
    "cp x ~/.claude/hooks/guard.sh", "cp x ~/.claude/agents/worker.md", "tee ~/.claude/skills/x/SKILL.md",
    "cp x $HOME/.claude/agents/w.md", "cp x ${HOME}/.claude/CLAUDE.md", "cp x ~/a/../.claude/agents/w.md", "rsync -a x/ ~/.claude/skills/",
    "find ~/.claude -delete", "rg --pre ./x.sh foo ~/.claude", "rg --pre=./x.sh foo .claude", "tree -o out.txt ~/.claude", "tree -fo out.txt .claude",
  ];
  const READS = [
    "cat ~/.claude/CLAUDE.md", "ls ~/.claude/skills", "grep -r x ~/.claude/agents", "head ~/.claude/hooks/guard.sh", "rg foo ~/.claude",
    "rg --pre-glob x foo ~/.claude", "tree ~/.claude", "cat ~/.claude/CLAUDE.md > notes.txt", "cp x .claude/agents/y.md", "cp x ~/.claude-x/y",
    "cp x ~/notes.claude/y",
  ];
  test("writes anywhere under it are flagged, readers are not", () => {
    for (const c of WRITES) expect([c, isHostControl(c)]).toEqual([c, true]);
    for (const c of READS) expect([c, isHostControl(c)]).toEqual([c, false]);
  });
  test("the literal claudeDir() path (CLAUDE_CONFIG_DIR) counts, a sibling does not", () => {
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = `${ctx.root}/cfg`;
    try {
      for (const c of [`cp x ${ctx.root}/cfg/agents/w.md`, `echo x >${ctx.root}/cfg/CLAUDE.md`, `cp --target-directory=${ctx.root}/cfg x`, `cp x ${ctx.root}/cfg`]) {
        expect([c, isHostControl(c)]).toEqual([c, true]);
      }
      for (const c of [`cat ${ctx.root}/cfg/CLAUDE.md`, `cp x ${ctx.root}/cfg2/a`]) expect([c, isHostControl(c)]).toEqual([c, false]);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved;
    }
  });
  test("a worker copying into ~/.claude/agents is denied, main asks", () => {
    expect(call(loose(), "coder", "Bash", { command: "cp x ~/.claude/agents/w.md" }).decision).toBe("deny");
    const m = decide({ tool_name: "Bash", tool_input: { command: "cp x ~/.claude/agents/w.md" }, cwd: ctx.project, session_id: MGR }, loose(), nodePolicyFs, { HOME: ctx.home });
    expect(m).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    const r = decide({ tool_name: "Bash", tool_input: { command: "cat ~/.claude/CLAUDE.md" }, cwd: ctx.project, session_id: MGR }, loose(), nodePolicyFs, { HOME: ctx.home });
    expect(r.decision).toBe("allow");
  });
});

describe("the dashboard API through the shell", () => {
  test("local /api routes are flagged, other hosts and paths are not", () => {
    for (const c of ["curl http://127.0.0.1:5757/api/claude/file?id=x", "curl localhost:5757/api/claude/settings", "curl -s http://[::1]:5757/api",
      "wget -qO- 127.0.0.1:9000//api/x", "curl http://0.0.0.0:5757/api/x"]) expect([c, isHostControl(c)]).toEqual([c, true]);
    for (const c of ["curl https://example.com/api", "curl http://127.0.0.1:5757/", "curl http://127.0.0.1:5757/apix", "curl http://mylocalhost:80/api/x",
      "cat src/api/x.ts"]) expect([c, isHostControl(c)]).toEqual([c, false]);
  });
});

describe("path normalisation cost", () => {
  test("an 80 KB nested dot-segment token is fast and never allowed", () => {
    const token = `${"a/".repeat(13_000)}${"../".repeat(13_000)}x`; // ~80 KB
    const command = `cp y ${token}`;
    const t0 = performance.now();
    isHostControl(command);
    expect(performance.now() - t0).toBeLessThan(20);
    const m = decide({ tool_name: "Bash", tool_input: { command }, cwd: ctx.project, session_id: MGR }, loose(), nodePolicyFs, { HOME: ctx.home });
    expect(m.decision).not.toBe("allow");
    expect(isHostControl(`cp x .claude/${"a/".repeat(500)}${"../".repeat(500)}settings.json`)).toBe(true);
    expect(isHostControl(`cp x --to=.claude/a/../settings.json`)).toBe(true);
  });
});

describe("web/MCP fetch of the dashboard API as host control", () => {
  const web = () => snapshotFor("autonomous", { coder: { web: "allow", mcp: "allow" }, main: { web: "allow" } });
  const DASH = [
    "http://127.0.0.1:5757/api/session", "https://localhost/api/x", "http://[::1]:80/api/session", "http://0.0.0.0:5757/api/claude/settings",
    "http://127.1:5757/api/session", "http://0x7f.0.0.1/api/session", "http://LOCALHOST:5757//api/x", "http://127.0.0.1/x/../api/x",
    "http://127.0.0.1/%61pi/session", "localhost:5757/api/session",
  ];
  test("a worker WebFetch of a local /api/ URL is denied, main asks", () => {
    for (const url of DASH) {
      const r = call(web(), "coder", "WebFetch", { url, prompt: "p" });
      expect([url, r.decision]).toEqual([url, "deny"]);
    }
    const m = decide({ tool_name: "WebFetch", tool_input: { url: DASH[0] }, cwd: ctx.project, session_id: MGR }, web(), nodePolicyFs, { HOME: ctx.home });
    expect(m).toMatchObject({ decision: "ask", rule: "owner-only:push" });
  });
  test("an MCP tool with a dashboard url is denied for a worker", () => {
    expect(call(web(), "coder", "mcp__browser__navigate", { url: DASH[0] }).decision).toBe("deny");
  });
  test("a Monitor ws.url at the dashboard API is host control: worker denied, main asks", () => {
    for (const url of ["ws://127.0.0.1:5757/api/managers/ws", "wss://localhost/api/x"]) {
      expect([url, call(web(), "coder", "Monitor", { ws: { url }, description: "d", timeout_ms: 1000 }).decision]).toEqual([url, "deny"]);
    }
    const m = decide({ tool_name: "Monitor", tool_input: { ws: { url: "ws://127.0.0.1:5757/api/x" }, description: "d", timeout_ms: 1000 }, cwd: ctx.project, session_id: MGR }, web(), nodePolicyFs, { HOME: ctx.home });
    expect(m).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    expect(call(web(), "coder", "Monitor", { ws: { url: "wss://events.example.com/api/stream" }, description: "d", timeout_ms: 1000 }).rule).not.toBe("owner-only:push");
  });
  test("other URLs keep the web cell", () => {
    for (const url of ["https://example.com", "http://127.0.0.1:5757/", "http://127.0.0.1:5757/apix", "https://example.com/api/session", "not a url"]) {
      const r = call(web(), "coder", "WebFetch", { url, prompt: "p" });
      expect([url, r.decision, r.rule]).toEqual([url, "allow", "role:coder.web"]);
    }
  });
});

describe(".mcp.json is a protected name for edits", () => {
  const edits = () => snapshotFor("autonomous", { coder: { edit: "allow" } });
  test("Write/Edit of the project's .mcp.json drops the allow", () => {
    for (const tool of ["Write", "Edit"]) {
      const r = call(edits(), "coder", tool, { file_path: `${ctx.project}/.mcp.json` });
      expect([tool, r.decision]).not.toEqual([tool, "allow"]);
    }
    expect(call(edits(), "coder", "Write", { file_path: `${ctx.project}/my.mcp.json` }).decision).toBe("allow");
  });
});
