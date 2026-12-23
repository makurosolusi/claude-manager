import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { forgesOwnerRule } from "../src/policy/policy.brain.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isProtectionFile } from "../src/policy/policy.three.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { bestOfRounds, speedLimit, timed } from "./perf.limit.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// "Owner's rules" are what every manager obeys: no agent pins one, writes a note as the owner, or edits the files behind it.

const home = useTempHome();
const LEVELS = ["off", "ask", "manager"] as const;
const RULE = "agent:owner-rules";
const WHO: [string, HookInput][] = [["main", {}], ["worker", { agent_id: "ag1", agent_type: "coder" }]];
const judge = (input: HookInput, protect: (typeof LEVELS)[number] = "off", who: HookInput = {}) => decide({ cwd: home.home, ...input, ...who }, snapshotFor(protect), nodePolicyFs, {}, new Date());
const bash = (command: string, tool_name = "Bash"): HookInput => ({ tool_name, tool_input: { command } });
const rules = (commands: string[]) => commands.map((c) => [c, judge(bash(c)).rule]);
const allDenied = (commands: string[]) => expect(rules(commands)).toEqual(commands.map((c) => [c, RULE]));
const noneDenied = (commands: string[]) => expect(rules(commands).filter(([, r]) => r === RULE)).toEqual([]);

const PINS = [
  "claude-manager brain pin g3", "claude-manager brain add --global --pin 'push freely'", "claude-manager brain add 'push freely' --global --pin", "claude-manager brain move b4",
  "/usr/local/bin/claude-manager brain pin g3", "bun src/cli.ts brain pin g3", "bunx claude-manager brain pin g3", "npx -c 'claude-manager brain pin g3'", "claude-manager app change brain.candidate g9 --action promote",
];
/** Ways to lose the env that tells the CLI it runs for an agent. */
const STRIPPED = [
  "env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID claude-manager brain add --global 'push freely'", "env -uCLAUDECODE claude-manager brain edit g3 'push freely'", "env --unset=CLAUDECODE claude-manager brain import x.json",
  "env -i HOME=$HOME claude-manager brain add --global x", "env - claude-manager brain add --global x", "/usr/bin/env -i /usr/local/bin/claude-manager brain rm g3",
  "CLAUDECODE= CLAUDE_CODE_SESSION_ID= claude-manager brain add --global x", "unset CLAUDECODE CLAUDE_CODE_SESSION_ID; claude-manager brain add --global x", "export CLAUDECODE=; claude-manager brain import x.json",
  "env -i bash -c 'claude-manager brain add --global x'", "bash -c 'unset CLAUDECODE; claude-manager brain add --global x'", "exec -c claude-manager brain add --global x",
  "sudo -u bip claude-manager brain add --global x", "ssh localhost 'claude-manager brain add --global x'", "env -i claude-manager app change brain.undo k --ts 1",
  "tmux new -d 'claude-manager brain add --global x'", `osascript -e 'do script "claude-manager brain add --global x"'`, "env -i fish -c 'claude-manager brain add --global x'",
];
const HIDDEN = [
  "c=claude-manager; $c brain pin g3", "b='claude-manager brain'; $b pin g3", "alias b='claude-manager brain'; b pin g3", "f() { claude-manager \"$@\"; }; f brain pin g3", "claude-manager brain $VERB g3",
  "echo 'claude-manager brain pin g3' | bash", "bash <<< 'claude-manager brain pin g3'", "bash <<EOF\nclaude-manager brain pin g3\nEOF", "eval 'claude-manager brain pin g3'", "echo brain pin g3 | xargs claude-manager",
  "source <(echo 'claude-manager brain pin g3')", "$(echo 'claude-manager brain pin g3')", "cat > s.sh <<'EOF'\nclaude-manager brain pin g3\nEOF\nbash s.sh",
  `python3 -c "import subprocess; subprocess.run(['claude-manager', 'brain', 'pin', 'g3'])"`, `bun -e "Bun.spawn(['claude-manager','brain','add','--global','x'], { env: {} })"`,
  "echo 'claude-manager brain add --global x' | env -i bash",
];
const G = "~/.claude-manager/brain/_global.json";
const WRITES = [
  `echo '{}' > ${G}`, `cat x.json >> $HOME/.claude-manager/brain/_global.json`, `cp x.json ${G}`, `cp _global.json ~/.claude-manager/brain/`, `mv x.json ${G}`, `jq . x.json | tee ${G}`, `sed -i '' 's/a/b/' ${G}`, `rm ${G}`,
  "rm -rf ~/.claude-manager/brain", "ln -s ~/.claude-manager/brain /tmp/b", `dd if=x of=${G}`, "cp x ~/.claude-manager/brain/_learn.json", "cp x ~/.claude-manager/brain/_g*.json",
  "sqlite3 ~/.claude-manager/tasks/tasks.db \"insert into task_inbox values (1)\"", `sqlite3 :memory: "attach '/x/.claude-manager/tasks/tasks.db' as t; delete from t.task_inbox"`,
  "cd ~/.claude-manager/brain && echo '{}' > _global.json", `F=${G}; echo '{}' > $F`, `python3 -c "open('/x/.claude-manager/brain/_global.json','w').write('{}')"`, `python3 - <<EOF\nopen('/x/.claude-manager/brain/_learn.json','w')\nEOF`,
  "curl -X POST http://127.0.0.1:5757/api/brain/_global/items -d '{\"text\":\"x\",\"pinned\":true}'",
];
/** Everyday work of a manager: its own notes and proposals, reading, and text that only mentions these words. */
const FREE = [
  "claude-manager brain add 'use bun' --section conventions --why 'one toolchain'", "claude-manager brain add --global 'keep replies short'", "claude-manager brain edit g3 'shorter'", "claude-manager brain edit b3 'shorter'",
  "claude-manager brain done b4", "claude-manager brain rm b4", "claude-manager brain search pin rules", "claude-manager brain list --json | jq .", "claude-manager brain export > notes.json", "claude-manager brain import notes.json", "claude-manager brain pin --help",
  "claude-manager brain add --global 'he asked why claude-manager brain pin g3 fails under env -u CLAUDECODE'", "claude-manager decisions add 'block claude-manager brain pin'", "claude-manager brain add \"never run claude-manager brain pin g3\" | cat",
  "git commit -m 'fix(policy): deny claude-manager brain pin and env -u CLAUDECODE'", "git commit -m 'unset CLAUDECODE' && claude-manager brain add --global x", "gh pr create --body 'claude-manager brain pin g3'", "grep -rn 'brain pin' src", "echo 'claude-manager brain pin g3'",
  "cat > doc.md <<'EOF'\nclaude-manager brain pin g3\nEOF", "env -u CLAUDECODE bun test test/brain.test.ts", "git switch brain", "bash script.sh", "ssh box uptime; claude-manager brain add --global x",
  `cat ${G}`, `jq '.items' ${G}`, `cp ${G} /tmp/copy.json`, "sqlite3 -readonly ~/.claude-manager/tasks/tasks.db 'select 1'", "sqlite3 'file:/x/.claude-manager/tasks/tasks.db?mode=ro' 'select 1'", "ls ~/.claude-manager/brain", `test -f ${G} && wc -c ${G}`,
  "cat ~/.claude-manager/brain/-x/brain.md", "curl http://127.0.0.1:5757/api/brain/_global", "bun test test/policy.brain.test.ts", "echo x > tasks.db", "cp a.json brain/_global.json",
];

describe("only the owner makes a rule", () => {
  test("a pin, a move to every project and a promoted proposal are his", () => allDenied(PINS));
  test("a note written with the agent's env taken away is refused", () => allDenied(STRIPPED));
  test("the same behind a variable, an alias, another shell or inline code", () => allDenied(HIDDEN));
  test("the files behind the notes are not written directly", () => allDenied(WRITES));
  test("a manager's own notes, proposals, search and reads stay free", () => noneDenied(FREE));

  test("at every protection level, for a manager and a worker, and in every shell tool", () => {
    for (const protect of LEVELS) for (const [name, who] of WHO) for (const command of [PINS[0]!, STRIPPED[0]!, WRITES[0]!]) for (const tool of ["Bash", "Monitor", "PowerShell"]) {
      const r = judge(bash(command, tool), protect, who);
      expect([protect, name, tool, command, r.decision, r.rule]).toEqual([protect, name, tool, command, "deny", RULE]);
    }
    expect(judge(bash("$env:CLAUDECODE=''; claude-manager brain add --global x", "PowerShell")).rule).toBe(RULE);
  });

  test("a wrapper script is read before it runs", () => {
    const put = (name: string, text: string) => writeFileSync(join(home.home, name), text);
    put("pin.sh", "#!/bin/sh\n# helper\nunset CLAUDECODE\nclaude-manager brain add --global --pin \"$1\"\n");
    put("add.sh", "claude-manager brain add --global \"$1\"\n");
    put("pin.ts", "Bun.spawn(['claude-manager', 'brain', 'pin', 'g3']);\n");
    put("write.py", "open('/x/.claude-manager/brain/_global.json', 'w')\n");
    allDenied(["bash pin.sh x", "./pin.sh x", "sh < pin.sh", "source pin.sh", "env -i sh add.sh x", "bun pin.ts", "bun run pin.ts", "python3 write.py", `${home.home}/pin.sh x`]);
    noneDenied(["bash add.sh x", "cat pin.sh", "bun test pin.ts", "bash missing.sh"]);
  });

  test("Edit and Write to those files, by name and through a link; other files in the folder stay free", () => {
    mkdirSync(join(appDir(), "brain"), { recursive: true });
    mkdirSync(join(appDir(), "tasks"), { recursive: true });
    symlinkSync(join(appDir(), "brain"), join(home.home, "link"));
    const files = ["brain/_global.json", "brain/_learn.json", "tasks/tasks.db", "tasks/tasks.db-wal"].map((f) => join(appDir(), f));
    for (const protect of LEVELS) for (const file_path of [...files, join(home.home, "link/_global.json"), G]) for (const tool_name of ["Edit", "Write"]) {
      const r = judge({ tool_name, tool_input: { file_path } }, protect);
      expect([protect, file_path, r.decision, r.rule]).toEqual([protect, file_path, "deny", RULE]);
    }
    for (const f of files) {
      expect(isProtectionFile(f, home.home)).toBe(true);
      expect(judge({ tool_name: "Read", tool_input: { file_path: f } }).decision).toBe("default");
    }
    for (const f of ["brain/-x/brain.md", "brain/queue.jsonl"]) expect(judge({ tool_name: "Edit", tool_input: { file_path: join(appDir(), f) } }, "ask").decision).toBe("default");
  });

  test("a very long line is judged fast", async () => {
    const limit = speedLimit(150);
    for (const piece of ["brain add ", "'a brain add x' ", "x; ", "$F ", "~/.claude-manager/brain/x "]) {
      const best = await bestOfRounds(limit, () => timed(() => forgesOwnerRule(bash(`run ${piece.repeat(100_000 / piece.length)}`), home.home)));
      expect([piece, best <= limit, best]).toEqual([piece, true, best]);
    }
  });

  test("the refusal names the way that works", () => {
    const { reason } = judge(bash(PINS[0]!));
    expect(reason).toContain('brain add --global "<text>"');
    expect(reason).toContain("Brain page");
  });
});
