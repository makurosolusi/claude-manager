import { test, expect, describe } from "bun:test";
import { classify } from "../src/host/crash.recovery.ts";
import type { ToolUse } from "../src/host/chat.events.ts";

// What a chat does after it crashed while this line was running (§7.3): "crash" goes on by itself, "crash-unsafe" waits.
const crashed = (command: string) => {
  const call: ToolUse = { id: "a", name: "Bash", input: { command } };
  return classify({ reason: "crash" }, { turnRunning: true, openCalls: [call], pendingApprovals: 0 });
};

const GOES_ON = [
  "git status",
  "git status --porcelain -b",
  "git --no-pager log --oneline -n 5",
  "git -C /tmp/repo status -sb",
  "git log --format='%h %s' --since=yesterday main..HEAD",
  "git diff --stat HEAD~1 -- src/a.ts",
  "git show abc123 --name-only",
  "git rev-parse --abbrev-ref HEAD",
  "git branch",
  "git branch -v",
  "git branch --show-current",
  "git branch --list 'feature/*'",
  "git remote -v",
  "git ls-files src | grep -c test",
  "git blame -L 1,5 README.md",
  "git describe --tags --always",
  "git cat-file -p HEAD",
  "git stash list",
  "git worktree list --porcelain",
  "git status; git log -3 && ls -la | head -20",
  "git log 2>/dev/null | tail -n 3",
  "git diff 2>&1 | wc -l",
  "cat .git/HEAD",
];

const WAITS = [
  "git push origin main",
  "git commit -m done",
  "git add -A",
  "git checkout main",
  "git fetch",
  "git branch new-name",
  "git branch -D old",
  "git branch -v new-name",
  "git branch --list -d old",
  "git remote -v add up https://example.test/r.git",
  "git stash",
  "git stash pop",
  "git worktree add ../w",
  "git status > out.txt",
  "git log >> out.txt",
  "git diff &> out.txt",
  "git status 2> err.txt",
  "git log >& out.txt",
  "git -c core.pager=less log",
  "git --config-env=core.editor=ED status",
  "git log --output=x",
  "git log --outp=x",
  "git diff --ext-diff",
  "git show --textconv HEAD:a",
  "git cat-file --filters HEAD:a",
  "GIT_PAGER=./x git log",
  "PAGER=x git diff",
  "env git status",
  "sudo git status",
  "sh -c 'git status'",
  "eval git status",
  "git log $(cat ref)",
  "git log `cat ref`",
  'git log "$REF"',
  "(git status)",
  "git status && rm -rf build",
  "git status | sh",
  "git log | less",
  "git status && claude-manager host stop",
  "cd /tmp/repo && git status",
  "/tmp/git status",
  "git status 'unclosed",
  "git stat\\us",
  "git frobnicate",
  "git",
];

describe("a crash while git was running", () => {
  test.each(GOES_ON)("only reads, goes on: %s", (command) => {
    expect(crashed(command)).toBe("crash");
  });
  test.each(WAITS)("may write or is unsure, waits: %s", (command) => {
    expect(crashed(command)).toBe("crash-unsafe");
  });
  test("one writing call among reading ones waits, and so does a pending approval", () => {
    const bash = (id: string, command: string): ToolUse => ({ id, name: "Bash", input: { command } });
    const base = { turnRunning: true, openCalls: [bash("a", "git status")], pendingApprovals: 0 };
    expect(classify({ reason: "crash" }, { ...base, openCalls: [...base.openCalls, bash("b", "git add -A")] })).toBe("crash-unsafe");
    expect(classify({ reason: "crash" }, { ...base, pendingApprovals: 1 })).toBe("crash-unsafe");
  });
});
