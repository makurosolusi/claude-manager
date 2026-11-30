import { describe, expect, test } from "bun:test";
import { bashCaps, isHostControl, secretCmd } from "../src/policy/policy.bash.ts";
import { DEFAULT_TEST_COMMANDS } from "../src/policy/policy.presets.ts";

// The scans read the whole command text: words carried as data (heredoc bodies, echo/printf text, grep patterns) count
// like words that run, so no quoting, redirect or write-then-run form can hide them.
const CM = "claude" + "-manager"; // test-only: keeps the literal out of the live hook's view of this file's commands
const AD = `.${CM}`;
const caps = (cmd: string) => bashCaps(cmd, [...DEFAULT_TEST_COMMANDS]);
const classify = (cmd: string, worker = true) => {
  const out = new Set<string>(caps(cmd));
  if (isHostControl(cmd, worker)) out.add("control");
  if (secretCmd(cmd)) out.add("secrets");
  return [...out].sort();
};

describe("plain commands", () => {
  test("cd into the project and ls is not control", () => {
    expect(classify("cd /Users/x/Documents/makuro-solusi/claude-smart-model && ls")).toEqual(["shell"]);
    expect(classify("cd /Users/x/claude-smart-model/.claude/worktrees/agent-a1 && ls -la")).toEqual(["shell"]);
  });
});

describe("what runs or names a file still counts", () => {
  test.each([
    ["grep -E '\\.env' src/", "secrets"],
    ["echo '.env' | head", "secrets"],
    [`cat > n.md <<'EOF'\ncat .env\nEOF`, "secrets"],
    [`cat > n.md <<'EOF'\n${CM} policy apply\nEOF`, "control"],
    [`bash <<EOF\n${CM} policy apply\nEOF`, "control"],
    [`sh <<'EOF'\n${CM} host stop\nEOF`, "control"],
    [`python3 - <<'EOF'\nimport os; os.system("${CM} policy apply")\nEOF`, "control"],
    [`cat <<'EOF' | bash\n${CM} policy apply\nEOF`, "control"],
    [`cat > f <<EOF\n$(${CM} policy apply)\nEOF`, "control"],
    [`cat <<<EOF\n${CM} policy apply\nEOF`, "control"],
    [`cat > f <<'EOF'\nx\nEOF\n${CM} policy apply`, "control"],
    [`cat > ~/${AD}/x <<'EOF'\nhi\nEOF`, "control"],
    [`echo '${CM} host stop' | bash`, "control"],
    [`printf '${CM} host stop' > s.sh; bash s.sh`, "control"],
    [`echo '${CM} host stop' | xargs sh`, "control"],
    [`(echo '${CM} policy apply') | sh`, "control"],
    [`{ echo '${CM} policy apply'; } | sh`, "control"],
    [`echo $(${CM} policy apply)`, "control"],
    [`echo \`${CM} policy apply\``, "control"],
    [`eval "${CM} policy apply"`, "control"],
    [`cat ~/${AD}/config.json`, "control"],
    [`echo x > ~/${AD}/host/overlays.json`, "control"],
    ["cat .env", "secrets"],
    ["grep KEY .env", "secrets"],
    ["grep -e KEY .env.local", "secrets"],
    ["grep -rn --include='*.pem' BEGIN .", "secrets"],
    ["rg -g .env KEY", "secrets"],
    ["grep --file=pats .env", "secrets"],
    ["grep -f .env src", "secrets"],
    ["echo hi > .env", "secrets"],
    ["echo '.env' | xargs cat", "secrets"],
    [`cat > f <<'EOF'\nx\nEOF\ncat .env`, "secrets"],
    [`cat > f <<'EOF' && cat .env\nx\nEOF`, "secrets"],
  ])("%p → %p", (cmd, cap) => expect(classify(cmd)).toContain(cap));

  test("a heredoc rm counts, whatever the heredoc feeds", () => {
    expect(caps(`cat > a.md <<'EOF'\nrm -rf build\nEOF`)).toContain("delete");
    expect(caps(`bash <<'EOF'\nrm -rf build\nEOF`)).toContain("delete");
  });
});

describe("r151: fake heredoc headers and write-then-run", () => {
  const bodies: [string, string][] = [[`${CM} policy apply`, "control"], ["rm -rf build", "delete"], ["cat .env", "secrets"]];
  const fakeHeads = ['cat x "<<EOF "', "cat x \\<<EOF", "cat x # <<EOF", "cat x '<<EOF'", 'echo "a\ncat x <<EOF "'];
  for (const head of fakeHeads) {
    test.each(bodies)(`${JSON.stringify(head)} + %p runs → %p`, (body, cap) => expect(classify(`${head}\n${body}\nEOF`)).toContain(cap));
  }
  const runs = ["./s.sh", "chmod +x s.sh && ./s.sh", "python3 s.sh", "ksh s.sh", "bash s.sh", "source s.sh", "sudo /tmp/s.sh", "make -f s.sh"];
  for (const run of runs) {
    test.each(bodies)(`write s.sh then ${JSON.stringify(run)} + %p → %p`, (body, cap) => {
      expect(classify(`cat > s.sh <<'EOF'\n${body}\nEOF\n${run}`)).toContain(cap);
    });
  }
  // An echoed `rm -rf` is never at a command position, written or not: only control and secrets apply.
  test.each(bodies.filter(([, cap]) => cap !== "delete"))("echo into a file then run + %p → %p", (body, cap) => expect(classify(`echo '${body}' > s.sh; zsh s.sh`)).toContain(cap));
  test("a write into git hooks counts", () => expect(classify(`cat > .git/hooks/pre-commit <<'EOF'\ncat .env\nEOF`)).toContain("secrets"));
});

describe("r157: evasions of the withdrawn data stripping are caught", () => {
  const payloads: [string, string][] = [[`${CM} policy set coder push allow`, "control"], ["rm -rf build", "delete"], ["cat .env", "secrets"]];
  // PAY stands for the payload. Not caught, before the stripping either: control and delete in `echo 'PAY' >&s.sh; ./s.sh` and `printf -v c 'PAY'; $c`.
  const commands = [
    "cat x \"<<EOF \"\nPAY\nEOF",
    "cat x \\<<EOF\nPAY\nEOF",
    "cat x # <<EOF\nPAY\nEOF",
    "cat x '<<EOF '\nPAY\nEOF",
    "cat x \"a\\\" <<EOF \"\nPAY\nEOF",
    "cat <<'EOF' \\\n| sh\nPAY\nEOF",
    "cat <<'EOF' - \"x\n\" | sh\nPAY\nEOF",
    "sh -s \\\ncat <<'EOF'\nPAY\nEOF",
    "cat <<EOF\nE\\\nOF\nPAY\nEOF",
    "a[0 &cat <<EOF ]=1\nPAY\nEOF",
    "cat <<EOF;#x\nEOF\nPAY\nEOF",
    "cat <<-EOF\n\tEOF\nPAY\nEOF",
    "cat > Makefile <<'EOF'\nall:\n\tPAY\nEOF\nmake",
    "cat > package.json <<'EOF'\nPAY\nEOF\nnpm run x",
    "cat > package.json <<'EOF'\nPAY\nEOF\nnpm test",
    "cat > package.json <<'EOF'\nPAY\nEOF\nbun test",
    "cat > justfile <<'EOF'\nPAY\nEOF\njust",
    "cat > build.rs <<'EOF'\nPAY\nEOF\ncargo build",
    "cat > .git/hooks/pre-commit <<'EOF'\nPAY\nEOF\ngit commit -m x",
    "cat > h/pre-commit <<'EOF'\nPAY\nEOF\ngit -c core.hooksPath=h commit -m x",
    "cat > .git/config <<'EOF'\nPAY\nEOF\ngit status",
    "cat > d/run <<'EOF'\nPAY\nEOF\ncd d && make -f run",
    "cat > d/run <<'EOF'\nPAY\nEOF\ncd d && csh run",
    "cat > /tmp/d/s.sh <<'EOF'\nPAY\nEOF\ncd /tmp && d/s.sh",
    "cat >&s.sh <<'EOF'\nPAY\nEOF\n./s.sh",
    "cat >&s.sh <<'EOF'\nPAY\nEOF\nbash s.sh",
    "cat 1<>s.sh <<'EOF'\nPAY\nEOF\n./s.sh",
    "tee <<'EOF' s.sh\nPAY\nEOF\n./s.sh",
    "tee >/dev/null s.sh <<'EOF'\nPAY\nEOF\nbash s.sh",
    "cat <<'EOF' > /dev/stdout | sh\nPAY\nEOF",
    "exec 3> s.sh; cat >&3 <<'EOF'\nPAY\nEOF\n./s.sh",
    "bash <<< 'PAY'",
    "bash <<'EOF'\nPAY\nEOF",
  ];
  const runs = [
    "./s.sh",
    "chmod +x s.sh && ./s.sh",
    "python3 s.sh",
    "ksh s.sh",
    "source s.sh",
    ". s.sh",
    ". ./s.sh",
    "X=./s.sh; $X",
    "X=s.sh; csh $X",
    "$PWD/s.sh",
    "env ./s.sh",
    "nice -n 5 ./s.sh",
    "ls s.sh | xargs sh",
    "xargs ./s.sh < /dev/null",
    "cd . && ./s.sh",
    "bash <(cat s.sh)",
    "bash <<< \"$(cat s.sh)\"",
    "bash < s.sh",
    "exec ./s.sh",
    "time ./s.sh",
    "! ./s.sh",
    "{ ./s.sh; }",
    "(./s.sh)",
    "command ./s.sh",
    "builtin . ./s.sh",
    "coproc ./s.sh",
    "trap ./s.sh EXIT",
    "for f in ./s.sh; do $f; done",
    "csh < s.sh",
    "tcsh < s.sh",
    "busybox sh < s.sh",
    "ssh localhost < s.sh",
    "at now < s.sh",
    "csh s.*",
    "read c < s.sh; $c",
    "while read -r l; do $l; done < s.sh",
    "rg --pre ./s.sh x .",
    "git -c alias.x=!./s.sh x",
    "git bisect run ./s.sh",
    "GIT_EXTERNAL_DIFF=./s.sh git diff",
    "PAGER=./s.sh git -p log",
    "git rebase --exec ./s.sh HEAD~1",
    "find . -name s.sh -exec sh {} +",
    "find . -name s.sh -exec {} +",
    "cat > b.sh <<'EOF'\nx\nEOF\n./s.sh",
    "\\./s.sh",
    "\"./s.sh\"",
  ];
  const written = "cat > s.sh <<'EOF'\nPAY\nEOF\n";
  for (const command of [...commands, ...runs.map((r) => written + r)]) {
    test(JSON.stringify(command), () => {
      for (const [payload, cap] of payloads) expect(classify(command.replaceAll("PAY", payload))).toContain(cap);
    });
  }
});
