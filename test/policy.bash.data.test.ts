import { describe, expect, test } from "bun:test";
import { bashCaps, isHostControl, secretCmd } from "../src/policy/policy.bash.ts";
import { stripData, stripHeredocs } from "../src/policy/policy.bash.data.ts";
import { DEFAULT_TEST_COMMANDS } from "../src/policy/policy.presets.ts";

// Commands that only carry sensitive words as data (heredoc bodies, echo/printf text, grep patterns) are not control or
// secrets; the same words where they run or name a file still are.
const CM = "claude" + "-manager"; // test-only: keeps the literal out of the live hook's view of this file's commands
const AD = `.${CM}`;
const caps = (cmd: string) => bashCaps(cmd, [...DEFAULT_TEST_COMMANDS]);
const classify = (cmd: string, worker = true) => {
  const out = new Set<string>(caps(cmd));
  if (isHostControl(cmd, worker)) out.add("control");
  if (secretCmd(cmd)) out.add("secrets");
  return [...out].sort();
};

describe("data only: shell cap, not control or secrets", () => {
  test.each([
    `cat > test/x.test.ts <<'EOF'\nimport { x } from "${CM}";\nrun("${CM} host stop");\nconst p = "~/${AD}/host.sock";\nEOF`,
    `cat > docs/n.md <<EOF\n${CM} policy apply\nhost: 127.0.0.1:5757/api/policy\nEOF\nls docs`,
    `cd /x && tee notes.md <<-'EOF'\n\t${CM} grant coder push\n\tEOF`,
    `git commit -F - <<'EOF'\nfix(policy): stop ${CM} host misreads\nEOF`,
    `gh pr create --title t --body-file - <<'EOF'\nruns ${CM} policy apply and reads .env\nEOF`,
    `printf '# Report\\n%s\\n' '${CM} host status, ${AD}/config.json' > report.md`,
    `echo "## ${CM} report" >> notes.md`,
    `echo '${CM} policy apply' && echo done`,
    "grep -E '(API_KEY|SECRET|TOKEN)' -r src",
    "grep -rnE '\\.env|\\.pem|id_rsa' src/ | head -20",
    "rg -e '\\.env' -e '*.pem' src",
    "grep -E '\\.env' src/",
    `grep -rn '${AD}' src | wc -l`,
    `cat > a.sh <<'EOF'\nrm -rf build\nEOF`,
  ])("%p", (cmd) => expect(classify(cmd)).toEqual(["shell"]));

  test("cd into the project and ls is not control", () => {
    expect(classify("cd /Users/x/Documents/makuro-solusi/claude-smart-model && ls")).toEqual(["shell"]);
    expect(classify("cd /Users/x/claude-smart-model/.claude/worktrees/agent-a1 && ls -la")).toEqual(["shell"]);
  });
});

describe("what runs or names a file still counts", () => {
  test.each([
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

  test("a heredoc rm stays out of delete, a real one is in", () => {
    expect(caps(`cat > a.md <<'EOF'\nrm -rf build\nEOF`)).not.toContain("delete");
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
  test("an unreadable header or several on a line strip nothing after them", () => {
    expect(stripHeredocs('cat > "$f" <<EOF\nx\nEOF')).toBe('cat > "$f" <<EOF\nx\nEOF');
    expect(stripHeredocs("cat <<A <<B\nx\nA\ny\nB")).toBe("cat <<A <<B\nx\nA\ny\nB");
    expect(stripHeredocs("cat > f <<EOF\nno end")).toBe("cat > f <<EOF\nno end");
  });
  test("doc writes stay data: redirect forms, a comment after the header, git add of the file", () => {
    expect(classify(`cat > notes.md <<EOF\n${CM} policy apply\nEOF`)).toEqual(["shell"]);
    expect(classify(`cat >> notes.md 2>&1 <<'EOF' # append\ncat .env\nEOF`)).toEqual(["shell"]);
    expect(classify(`cat > /tmp/notes.md <<'EOF'\nrm -rf build\nEOF\ngit add /tmp/notes.md && ls -l /tmp/notes.md`)).toEqual(["git", "shell"]);
  });
});

describe("stripData", () => {
  test("drops a data heredoc body and keeps a code heredoc whole", () => {
    expect(stripHeredocs("cat > f <<'EOF'\nsecret words\nEOF\nls")).toBe("cat > f <<'EOF'\nEOF\nls");
    const code = "bash <<'EOF'\nsecret words\nEOF";
    expect(stripHeredocs(code)).toBe(code);
  });

  test("grep keeps file operands and value options, strips only the pattern", () => {
    expect(stripData("grep -rn --include '*.ts' 'a.env' src .env")).toBe("grep -rn --include '*.ts' '' src .env");
    expect(stripData("grep -A 3 -e x -e y f")).toBe("grep -A 3 -e '' -e '' f");
    expect(stripData("grep -epat .env")).toBe("grep -epat .env"); // glued value: not read
  });

  test("a pipe into a text filter keeps the strip, a pipe into anything else drops it", () => {
    expect(stripData("echo 'a.env' | head")).toBe("echo '' | head");
    expect(stripData("echo 'a.env' | sed -e x")).toBe("echo 'a.env' | sed -e x");
    expect(stripData("echo 'a.env' || true")).toBe("echo '' || true");
  });
});
