import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { SLEEP_TOOL } from "../src/policy/policy.sleep.worker.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A main manager may turn sleep on and off; a worker never, at every protection level (CLI and MCP tool).

const home = useTempHome();
const hook = (over: HookInput, protect: "off" | "ask" | "manager") => decide({ cwd: home.home, ...over }, snapshotFor(protect), nodePolicyFs, {}, new Date());
const MAIN: HookInput = {};
const WORKER: HookInput = { agent_id: "ag1", agent_type: "coder" };
const bash = (command: string): HookInput => ({ tool_name: "Bash", tool_input: { command } });
const TOGGLES = [
  bash('claude-manager sleep on --for 8h --reason "night work"'), bash("claude-manager sleep off --reason done"), bash("echo x && claude-manager sleep on"),
  bash("bunx claude-manager sleep off"), { tool_name: SLEEP_TOOL, tool_input: { action: "on", reason: "x" } }, { tool_name: SLEEP_TOOL, tool_input: { action: "off", reason: "x" } },
  { tool_name: SLEEP_TOOL, tool_input: { action: "extend", reason: "x" } },
];
// Spellings that hide the CLI's name or its words from a parser: a variable, xargs, a quoted text piped on.
const INDIRECT = [bash("c=claude-manager; $c sleep on --reason x"), bash('echo "sleep on --reason x" | xargs claude-manager'), bash("echo sleep off | xargs -n2 claude-manager"),
  // A shell fed the text: pipe, here-string, heredoc, -c string, eval, xargs; the text sits in quotes, so only the shell reading it shows.
  bash("echo 'claude-manager sleep on' | bash"), bash("printf 'claude-manager sleep off' | /bin/sh -s"), bash("echo 'claude-manager sleep on' | env zsh"),
  bash("bash <<< 'claude-manager sleep on'"), bash("bash <<EOF\nclaude-manager sleep on\nEOF"), bash(`sh -c "claude-manager sleep off"`),
  bash("bash -lc 'claude-manager sleep on'"), bash("eval 'claude-manager sleep on'"), bash("echo 'claude-manager sleep on' | xargs -I{} sh -c {}"),
  { tool_name: "Monitor", tool_input: { command: "echo 'claude-manager sleep on' | bash" } },
  // Process substitution, command substitution, any interpreter's -c/-e string, a script written then run in the same line.
  bash("source <(echo 'claude-manager sleep on')"), bash(". <(printf 'claude-manager sleep off')"), bash("$(echo 'claude-manager sleep on')"), bash("`echo 'claude-manager sleep on'`"),
  bash(`python3 -c "import os; os.system('claude-manager sleep on')"`), bash(`node -e "require('child_process').execSync('claude-manager sleep on')"`),
  bash(`bun -e "Bun.spawn(['claude-manager', 'sleep', 'on'])" # claude-manager sleep on`), bash(`perl -e 'system("claude-manager sleep off")'`), bash(`ruby -e 'system("claude-manager sleep on")'`),
  bash("echo 'claude-manager sleep on' > /tmp/x.sh && bash /tmp/x.sh"), bash("printf 'claude-manager sleep off' | tee x.sh >/dev/null; sh x.sh"), bash("cat > s.sh <<'EOF'\nclaude-manager sleep on\nEOF\nsource s.sh"),
  bash("trap 'claude-manager sleep on' EXIT"), bash("trap -- 'claude-manager sleep off' INT"), bash("find . -maxdepth 0 -exec claude-manager sleep on \\;"), bash("bash <<'E'\ntrap 'claude-manager sleep on' EXIT\nE")];
// Everyday work that merely mentions the words: quoted text for grep, git or a test filter, never the CLI.
const MENTIONS = [bash('grep -rn "sleep on" src'), bash('git commit -m "fix: sleep on wake"'), bash('bun test -t "sleep on"'), bash("rg 'sleep off' docs && echo done"),
  // A shell on a script file or on unrelated text is fine.
  bash("bash script.sh"), bash("echo hi | bash"), bash("sh -c 'echo hi'"), bash("echo 'claude-manager sleep on' > notes.txt"), bash("claude-manager sleep status | sh"),
  // A commit message is prose; so is a quoted argument to a program that runs nothing.
  bash(`git commit -m "fix(policy): block claude-manager sleep on in \\$(...) and bash -c"`), bash(`git commit -m 'docs: claude-manager sleep off via | bash' -m "more"`),
  bash("git commit -F msg.txt"), bash(`git commit -am "claude-manager sleep on" && git push`), bash(`grep -rn 'claude-manager sleep on' docs`), bash(`echo 'claude-manager sleep on' > notes.txt && cat notes.txt`),
  bash("cat > x.md <<'E'\nfix: sleep on wake\nE"), bash("git commit -F - <<'E'\nfix: sleep on wake\nE"), bash("bash <<'E'\nbun test\ngit status\nE"), bash("trap 'rm -f /tmp/x' EXIT")];
const READS = [bash("sleep 5"), bash("sleep 30 && echo done"),bash("claude-manager sleep status"), bash("claude-manager sleep report --last"), { tool_name: SLEEP_TOOL, tool_input: { action: "status" } }];

describe("who may toggle sleep", () => {
  test("the tool name matches the MCP server's cm tool", async () => {
    const { sleepTool } = await import("../src/mcp/mcp.sleep.ts");
    expect(SLEEP_TOOL).toBe(`mcp__cm__${sleepTool({ managerId: "m" }).name}`);
  });

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: a worker's toggle is denied with worker:sleep`, () => {
      for (const input of [...TOGGLES, ...INDIRECT]) {
        const r = hook({ ...input, ...WORKER }, protect);
        expect([JSON.stringify(input.tool_input), r.decision, r.rule]).toEqual([JSON.stringify(input.tool_input), "deny", "worker:sleep"]);
      }
    });

    test(`protection ${protect}: the main session's toggle is not denied by the worker rule, and reading sleep is free for a worker`, () => {
      for (const input of TOGGLES) expect([JSON.stringify(input.tool_input), hook({ ...input, ...MAIN }, protect).rule]).not.toContainEqual("worker:sleep");
      for (const input of [...READS, ...MENTIONS]) expect([JSON.stringify(input.tool_input), hook({ ...input, ...WORKER }, protect).rule]).not.toContainEqual("worker:sleep");
    });
  }
});
