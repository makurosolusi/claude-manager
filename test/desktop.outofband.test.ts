import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { DESKTOP_REFUSAL, desktopOutOfBandResult } from "../src/policy/desktop.outofband.ts";
import { policyRefusal } from "../src/server/workspace.shells.agent.policy.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";

// The commands below are only parsed, never run.
const bash = (command: string, over: Record<string, unknown> = {}) => ({ session_id: "s-1", agent_id: "a-1", agent_type: "coder", tool_name: "Bash", tool_input: { command }, ...over });

const REFUSED: [string, string][] = [
  ["cliclick c:100,200", "cliclick"],
  ["/opt/homebrew/bin/cliclick p", "cliclick"],
  ["screencapture -x a.png", "screencapture"],
  ["cd /tmp && sudo screencapture a.png", "screencapture"],
  ["bash -c 'screencapture -x a.png'", "screencapture"],
  ["bash <<'EOF'\nscreencapture a.png\nEOF", "screencapture"],
  ["tccutil reset All", "tccutil"],
  [`osascript -e 'tell application "System Events" to keystroke "a"'`, "system-events"],
  [`osascript <<'EOF'\ntell application "System Events" to keystroke "a"\nEOF`, "system-events"],
  [`echo 'tell application "System Events" to key code 36' | osascript`, "system-events"],
  [`osascript -l JavaScript -e 'Application("System Events").keystroke("a")'`, "system-events"],
  ["cua-driver click 1 2", "driver"],
  ["peekaboo see", "driver"],
  ["npx -y @steipete/peekaboo see", "driver"],
  ["open -a Peekaboo", "driver"],
  ["launchctl bootout gui/501/dev.claude-manager.desktop", "launchctl"],
  ["launchctl kickstart -k gui/501/dev.claude-manager.dashboard", "launchctl"],
  ["nc -U ~/.claude-manager/desktop/helper.sock", "helper"],
  ["echo x > ~/.claude-manager/desktop/helper.sock", "helper"],
  ["open ~/Applications/claude-manager/claude-manager.app", "helper"],
  ["open -b com.makuro.claude-manager.desktop", "helper"],
  [`python3 -c "s.connect('/Users/me/.claude-manager/desktop/helper.sock')"`, "helper"],
  [`bun -e "Bun.spawn(['screencapture','a.png'])"`, "helper"],
  ["rm ~/.claude-manager/desktop/stopped", "helper"],
  ["cd ~/.claude-manager && rm desktop/stopped", "helper"],
  [`rm -rf "$HOME/.claude-manager/desktop"`, "helper"],
  ["cat ~/.claude-manager/desktop/note.json", "helper"],
  ["cp x.jpg desktop/seen/a-1.jpg", "helper"],
  ["echo x > ~/.claude-manager/desktop/note.json", "helper"],
  [`python3 -c "import os; os.remove(os.path.expanduser('~/.claude-manager/desktop/stopped'))"`, "helper"],
];

const ALLOWED = [
  'git commit -m "docs: screencapture"',
  'git commit -m "fix: tccutil reset and helper.sock handling"',
  `git commit -F - <<'EOF'\nscreencapture and cliclick are refused\nEOF`,
  "cat > notes.md <<'EOF'\ntccutil reset All\nEOF",
  'echo "cliclick"',
  "grep -rn screencapture src",
  "rg helper.sock src",
  "bun test test/desktop.outofband.test.ts",
  "git add src/desktop/desktop.gate.ts",
  "ls src/desktop",
  "grep -r stopped src/server/desktop.broker.ts",
  "bun test ./test/desktop.gate.test.ts",
  "ls ~/.claude-manager/desktop-notes",
  'git commit -m "fix: keep ~/.claude-manager/desktop/stopped"',
  `osascript -e 'display notification "done"'`,
  "launchctl list",
  "launchctl print gui/501/com.example.other",
  "claude-manager desktop see",
  "open ~/Applications/claude-manager.app",
  "",
];

describe("desktopOutOfBandResult", () => {
  test.each(REFUSED)("refuses %s", (command, form) => {
    expect(desktopOutOfBandResult(bash(command))).toEqual({ decision: "deny", row: "coder", cap: null, rule: `desktop:outofband:${form}`, reason: DESKTOP_REFUSAL });
  });

  test.each(ALLOWED)("allows %s", (command) => {
    expect(desktopOutOfBandResult(bash(command))).toBeNull();
  });

  test("the manager's own session, Monitor and driver tools too; other tools are left alone", () => {
    expect(desktopOutOfBandResult(bash("screencapture a.png", { agent_id: undefined, agent_type: undefined }))).toMatchObject({ row: "main" });
    expect(desktopOutOfBandResult(bash("screencapture a.png", { tool_name: "Monitor" }))).not.toBeNull();
    expect(desktopOutOfBandResult(bash("", { tool_name: "mcp__cua-driver__click" }))).toMatchObject({ rule: "desktop:outofband:driver" });
    expect(desktopOutOfBandResult(bash("screencapture a.png", { tool_name: "Write" }))).toBeNull();
    expect(desktopOutOfBandResult({ tool_name: "Bash" })).toBeNull();
  });

  test("file tools may not write Desktop's folder; reading and other files are free", () => {
    const file = (tool_name: string, tool_input: Record<string, string>) => desktopOutOfBandResult({ ...bash(""), tool_name, tool_input });
    const path = "/Users/me/.claude-manager/desktop/stopped";
    for (const tool of ["Write", "Edit", "MultiEdit"]) expect(file(tool, { file_path: path })).toMatchObject({ rule: "desktop:outofband:helper" });
    expect(file("NotebookEdit", { notebook_path: "/Users/me/.claude-manager/x/../desktop/a.ipynb" })).not.toBeNull();
    expect(file("Read", { file_path: path })).toBeNull();
    expect(file("Write", { file_path: "/Users/me/Projects/claude-manager/src/desktop/desktop.gate.ts" })).toBeNull();
  });

  test("the terminal tools of a manager are refused the same way", () => {
    expect(policyRefusal("screencapture -x a.png", "/tmp", "m-1", null)).toBe(DESKTOP_REFUSAL);
  });
});

test("the PreToolUse hook denies it with protection off, and lets a commit message through", async () => {
  const e = hookEnv(true, { protect: "off" });
  const cli = ["bun", join(import.meta.dir, "../src/cli.ts")];
  const call = (command: string) => runHookProc(cli, e.env, JSON.stringify({ ...bash(command), cwd: e.project }));
  try {
    const denied = await call("screencapture -x a.png");
    expect(JSON.parse(denied.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: DESKTOP_REFUSAL });
    expect(e.auditLines().map((l) => JSON.parse(l).rule)).toEqual(["desktop:outofband:screencapture"]);
    expect((await call('git commit -m "docs: screencapture"')).stdout).not.toContain('"deny"');
  } finally {
    e.cleanup();
  }
}, 30_000);
