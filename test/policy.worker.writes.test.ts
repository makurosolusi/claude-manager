import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { writesByShell } from "../src/policy/policy.worker.writes.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A worker's shell command that writes a file is denied (`worker:shell-write`); the main session and plain commands are not.

const home = useTempHome();
const hook = (over: HookInput, protect: "off" | "ask" | "manager" = "off") => decide({ cwd: home.home, ...over }, snapshotFor(protect), nodePolicyFs, {}, new Date());
const WORKER: HookInput = { agent_id: "ag1", agent_type: "coder" };
const bash = (command: string): HookInput => ({ tool_name: "Bash", tool_input: { command } });
const denied = (command: string, tool = "Bash") => hook({ ...WORKER, tool_name: tool, tool_input: { command } }).rule === "worker:shell-write";

const WRITES = [
  "sed -i 's/a/b/' src/x.ts", "sed -i.bak 's/a/b/' x", "sed --in-place 's/a/b/' x", "sed -ni 's/a/b/p' x", "sed -E -i 's/a/b/' x", "sed -i '' 's/a/b/' x",
  "perl -pi -e 's/a/b/' x", "perl -i.bak -pe 's/a/b/' x", "perl -i -ne 'print' x", "ruby -i -pe 'x' f",
  "awk -i inplace '{print}' f", "gawk -i inplace '{print}' f",
  "echo x > f", "echo x >> f", "printf 'x' > src/f.ts", "cat > f <<EOF\nhello\nEOF", "cat >> f <<'EOF'\nx\nEOF", "echo x >f", "echo x 2> err.log", "cmd &> out.log", "echo x >| f",
  "ls && echo x > f", "echo x | tee f", "echo x | tee -a f", "tee f < in", "echo x > /tmp/other/f", "echo x > /tmp/claude/../f", "echo x > $TMPDIR/../f",
  "dd if=/dev/zero of=f", "dd of=f", "cat | install -m 644 /dev/stdin f", "cp /dev/stdin f",
  `python3 -c "open('f','w').write('x')"`, `python -c 'open("f", "a").write("x")'`, `python3 -c "from pathlib import Path; Path('f').write_text('x')"`,
  `node -e "require('fs').writeFileSync('f','x')"`, `node -e "fs.appendFileSync('f', 'x')"`, `bun -e "await Bun.write('f','x')"`, `bun -e "Bun.write('f', 'x')"`,
  `ruby -e "File.write('f','x')"`, `ruby -e 'File.open("f","w"){|f| f.puts 1}'`, `perl -e 'open(F, ">f"); print F 1'`,
  "python3 - <<'EOF'\nwith open(p, 'w') as f:\n    f.write('x')\nEOF", "python3 <<EOF\nPath('f').write_text('x')\nEOF", "python3 - <<'EOF'\nimport os\nos.rename('a', 'b')\nEOF",
  "echo \"open('f','w').write('x')\" | python3 -", "node - <<'EOF'\nrequire('fs').writeFileSync('f', 'x')\nEOF", "bun - <<'EOF'\nawait Bun.write('f', 'x')\nEOF",
  "ruby <<'EOF'\nFile.write('f', 'x')\nEOF", "perl <<'EOF'\nunlink('f');\nEOF", "sudo python3 - <<'EOF'\nopen('f','wb').write(b'x')\nEOF",
  `python3 -c "import os; os.remove('f')"`, `python3 -c "import shutil; shutil.copy('a','b')"`, `python3 -c "import pathlib; pathlib.Path('f').unlink()"`,
  `node -e "fs.renameSync('a','b')"`, `node -e "fs.rmSync('d',{recursive:true})"`, `node -e "require('fs').promises.writeFile('f','x')"`, `node --eval "fs.unlinkSync('f')"`,
  `bun -e "await Bun.file('f').writer().end()"`, `deno eval "Deno.writeTextFileSync('f','x')"`, `ruby -e "FileUtils.rm('f')"`, `ruby -e "File.delete('f')"`, `perl -e "unlink('f')"`,
  `php -r "file_put_contents('f','x');"`, `php -r "fopen('f','w');"`, `python3 -c "import os; os.system('sed -i s/a/b/ f')"`, `python3 -c "open('f', mode='w')"`,
  "env PYTHONPATH=. python3 -c \"open('f','w')\"", "timeout 5 python3 -c \"open('f','w')\"", "bash -c \"python3 -c 'open(1,\\\"w\\\")'\"", "sh -c 'python3 - <<EOF\nopen(\"f\",\"w\")\nEOF'",
  "bash -c 'echo x > f'", "sudo sh -c \"sed -i 's/a/b/' f\"", "echo $(echo x > f)", "(echo x > f)", "env FOO=1 tee f",
];
const OK = [
  "echo x > /dev/null", "ls 2>/dev/null", "cmd > /dev/null 2>&1", "echo err >&2", "echo x 1>&2", "cmd 2>&1 | tee",
  "echo x > /tmp/claude/f", "cat > /tmp/claude-501/proj/s/f <<EOF\nx\nEOF", "echo x > /private/tmp/claude/a/b", "echo x > $TMPDIR/f", "echo x > ${TMPDIR}/f",
  "echo x | tee /tmp/claude/f", "sed -i 's/a/b/' /tmp/claude/f", "dd if=a of=/tmp/claude/o",
  "git commit -F - <<'EOF'\nfeat(x): y > z\nEOF", "git commit -m 'a > b'", "gh pr create --body-file - <<'EOF'\nx > y\nEOF", "gh issue comment 1 --body-file -",
  "grep '>' f", "grep -rn \"a > b\" src", "echo 'x > f'", "echo \"x >> f\"", "rg '=> {' src", "sed 's/a/b/' f", "sed -n '1,5p' f", "sed -e 's/a/b/' f > /dev/null",
  "awk '{print $1}' f", "perl -e 'print 1'", "perl -MFile::Spec -e 'print 1'", "python3 -c 'print(1)'", "python3 -c \"open('f').read()\"", "python3 -c \"open('f','r')\"",
  "node -e 'console.log(1)'", "node -e \"fs.readFileSync('f')\"", "bun -e 'console.log(1)'", "ruby -e 'puts 1'", "python3 script.py", "node build.js",
  `python3 -c "import json,sys; print(json.load(open('f'))['a'])"`, `python3 -c "import sys; sys.stdout.write('x')"`, `python3 -c "import os; print(os.path.exists('f'))"`,
  `python3 -c "print(open('f','rb').read())"`, `node -e "console.log(JSON.parse(fs.readFileSync('f')).a)"`, `node -p "require('./package.json').version"`, `bun -e "console.log(await Bun.file('f').text())"`,
  `perl -ne 'print if /x/' f`, `ruby -e "puts File.read('f')"`, `php -r "echo 1;"`, "python3 --version", "python3 -m pytest -q", "python3 -u script.py < in.txt",
  "python3 - <<'EOF'\nimport json\nprint(json.load(open('f')))\nEOF", "python3 <<EOF\nprint(1)\nEOF", "cat f | python3 -c 'import sys; print(len(sys.stdin.read()))'",
  "echo '{}' | python3 -m json.tool", "echo x | python3 -", "node - <<'EOF'\nconsole.log(fs.readFileSync('f', 'utf8'))\nEOF", "git commit -F - <<'EOF'\nfix: open(f, 'w') is blocked\nEOF",
  "bun test test/x.test.ts", "bun scripts/build.ts", "bunx tsc --noEmit", "bun run build", "mkdir -p a/b", "rm -rf a", "rm f", "mv a b", "cp a b", "cp -r a b",
  "tee", "dd if=a", "install -m 755 a b", "cat f", "cat f | grep x", "ls > /dev/null; echo ok", "diff <(ls a) <(ls b)", "[ 2 -gt 1 ] && echo yes", "echo $((2>1))",
  "# echo x > f", "x=1", "git diff > /dev/null", "ssh host 'echo x' ", "echo 'a' ; echo 'b'",
];

describe("policy.worker.writes", () => {
  test.each(WRITES)("denies a worker: %s", (cmd) => expect(denied(cmd)).toBe(true));
  test.each(OK)("allows a worker: %s", (cmd) => expect(denied(cmd)).toBe(false));

  // The connection guard realpaths /dev/std* (EACCES under some sandboxes), so these two are read by the rule itself.
  test.each(["echo x > /dev/stderr", "echo x > /dev/stdout"])("allows stream %s", (cmd) => expect(writesByShell(bash(cmd))).toBe(false));

  test("every protection level denies, with the Edit/Write message", () => {
    for (const protect of ["off", "ask", "manager"] as const) {
      const r = hook({ ...WORKER, ...bash("sed -i s/a/b/ f") }, protect);
      expect(r.decision).toBe("deny");
      expect(r.rule).toBe("worker:shell-write");
      expect(r.reason).toContain("Edit/Write tools");
      expect(r.reason).toContain("Edit/Write only; shell writes are blocked (python/node/heredoc too)");
    }
  });

  // A heredoc body that only mentions the owner channel (a doc naming /api/feedback beside a curl line) is still a shell write:
  // the worker is told so, not that the step is the owner's alone.
  test.each([
    "cat > docs/a.md <<'EOF'\nsee /api/feedback\ncurl -s localhost/api/feedback\nEOF",
    "cat > src/x.ts <<'EOF'\nawait fetch('/api/telegram/status');\nEOF",
    "cat > docs/b.md <<'EOF'\nthe state lives in ~/.claude-manager/telegram\nEOF",
  ])("a write that only names the channel in its body gets the shell-write reason: %s", (cmd) => {
    for (const protect of ["off", "ask", "manager"] as const) {
      const r = hook({ ...WORKER, ...bash(cmd) }, protect);
      expect(r.decision).toBe("deny");
      expect(r.rule).toBe("worker:shell-write");
      expect(r.reason).toContain("Edit/Write only; shell writes are blocked");
      expect(r.reason).not.toContain("owner's alone");
    }
  });

  // A real owner-only target keeps the owner-only reason, whether or not the command also writes.
  test.each([
    "echo x > ~/.claude-manager/telegram/telegram.db",
    "curl -s -X POST localhost:3000/api/telegram/test > out.json",
    "claude-manager telegram pair > out.txt",
    "cat > f && claude-manager nodes feedback-token",
    "echo x | tee ~/.claude-manager/telegram/dashboard.key",
  ])("a real owner-only target keeps the owner-only reason: %s", (cmd) => {
    const r = hook({ ...WORKER, ...bash(cmd) });
    expect(r.decision).toBe("deny");
    expect(r.rule).toBe("agent:owner-channel");
    expect(r.reason).toContain("owner's alone");
  });

  test("the main session is never blocked", () => {
    for (const cmd of WRITES) expect(hook(bash(cmd)).rule).not.toBe("worker:shell-write");
  });

  test("Monitor and PowerShell calls are read too", () => {
    expect(denied("echo x > f", "Monitor")).toBe(true);
    expect(denied("'x' > f.txt", "PowerShell")).toBe(true);
    expect(denied("Get-Content f", "PowerShell")).toBe(false);
  });

  test("non-shell tools and a missing command are ignored", () => {
    expect(hook({ ...WORKER, tool_name: "Edit", tool_input: { file_path: "f", old_string: "a", new_string: "b" } }).rule).not.toBe("worker:shell-write");
    expect(hook({ ...WORKER, tool_name: "Bash", tool_input: {} }).rule).not.toBe("worker:shell-write");
  });
});
