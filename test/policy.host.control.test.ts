import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commands } from "../src/commands/commands.registry.ts";
import { isHostControl, isOwnerOnly } from "../src/policy/policy.bash.ts";
import { stripCommitMessages } from "../src/policy/policy.bash.commit.ts";
import { OWNER_ONLY_TOKENS } from "../src/policy/policy.presets.ts";

const MID = "11111111-2222-4333-8444-555555555555"; // test-only manager id
const cm = (args: string) => `claude-manager ${args}`.trim();

/** Every registered command: argument lists that only read, and ones that write or control (owner-only). */
const TABLE: Record<string, { read: string[]; owner: string[] }> = {
  install: { read: ["--help"], owner: ["", "--scope project", "--yes"] },
  uninstall: { read: ["-h"], owner: ["", "--yes"] },
  roles: { read: ["", "set --help"], owner: ["set coder think", "add x --tier work", "edit x --disable", "rm x", "enable x"] },
  tier: { read: [""], owner: ["set think claude-opus-5-5"] },
  policy: { read: ["show", "show --json", "audit --since 7d", "apply --help"], owner: ["", "apply strict --yes", "set coder push allow", "escalate off", "enable", "disable", "--json show"] },
  orders: { read: ["", "list", "--json", "list --json", "--help", "clear --help"], owner: ["clear", "sync", "list x", "--json clear", "clear --all"] },
  sleep: { read: ["status", "status --json", "report --last"], owner: ["", "on --yes", "off"] },
  projects: { read: ["list", "list --hidden"], owner: ["", "hide /x", "unhide /x"] },
  sessions: { read: ["list", "list --archived"], owner: ["", "archive abc", "unarchive abc", "forget abc --yes"] },
  sync: { read: ["", "--help"], owner: [] },
  stats: { read: ["", "--by day --since 7d --json"], owner: [] },
  dashboard: { read: ["--help"], owner: ["", "--port 9000", "--read-only"] },
  devices: { read: ["list"], owner: ["", "pair", `revoke ${MID}`, "revoke --all"] },
  host: { read: ["status", "status --json"], owner: ["", "start", "stop", "serve"] },
  run: { read: ["--help"], owner: ["", "--continue", MID] },
  workers: {
    read: ["", "--json", MID, `${MID} --json`, "stop --help"],
    owner: [`stop ${MID} t1`, `pause ${MID} t1`, `resume ${MID} t1`, `stop ${MID} t1 --force`, `stop ${MID} --all --yes`,
      `stop abc --all --force --yes`, `kill ${MID}`, `${MID} t1`, `${MID} --all`, "--force", `${MID} ${MID}`],
  },
  budget: { read: ["", "--json", "--help", "set --help"], owner: ["set --daily 30", "set --off", "add", "--json add", "add --json", "set --manager x --daily 5", "bogus"] },
  triage: { read: ["", "--json", "--help"], owner: ["mode auto --yes", "mode off", "mode shadow", "--json mode off", "bogus"] },
  doctor: { read: ["", "--help"], owner: [] },
  update: { read: ["--help"], owner: ["", "--check"] },
  attach: { read: ["--help", "-h"], owner: ["", MID, `${MID} --read-only`] },
};

describe("claude-manager read-only allowlist", () => {
  test("the table covers every registered command", () => {
    expect(Object.keys(TABLE).sort()).toEqual(commands.map((c) => c.name).sort());
  });

  for (const [name, { read, owner }] of Object.entries(TABLE)) {
    test(`${name}: reads stay open, writes are host control`, () => {
      for (const a of read) expect([a, isHostControl(cm(`${name} ${a}`))]).toEqual([a, false]);
      for (const a of owner) expect([a, isHostControl(cm(`${name} ${a}`))]).toEqual([a, true]);
    });
  }

  test.each(["", "-h", "--help", "-v", "--version", "help", "help workers"])("global read-only: %p", (a) => {
    expect(isHostControl(cm(a))).toBe(false);
  });

  test.each(["hook", "mcp serve", "hook --help", "frobnicate", "frobnicate --help", "constructor", "__proto__", "--json workers", "WORKERS stop x y"])(
    "unknown, fast-path or future subcommand is owner-only: %p",
    (a) => expect(isHostControl(cm(a))).toBe(true),
  );

  test.each([
    "bunx claude-manager workers stop abc --all --force --yes",
    "bunx claude-manager@0.6.1 workers stop abc t1",
    "npx -y claude-manager workers pause abc t1",
    "/usr/local/bin/claude-manager workers stop abc t1",
    "./node_modules/.bin/claude-manager workers resume abc t1",
    "~/.bun/bin/claude-manager policy set coder push allow",
    "Claude-Manager workers stop abc t1",
    `"claude-manager" 'workers' stop abc t1`,
    "env X=1 claude-manager workers stop abc t1",
    "sh -c 'claude-manager workers stop abc t1'",
    "claude-manager doctor && claude-manager workers stop abc t1",
    "claude-manager doctor\nclaude-manager workers stop abc t1",
    "claude-manager workers \\\n stop abc t1",
    "claude-manager workers # stop",
    "claude-manager workers stop abc t1 # --help",
    "claude-manager $(echo workers) stop abc t1",
    "xargs claude-manager workers stop",
    'sh -c "claude-manager policy apply"',
    "FOO=1 claude-manager host stop",
    "timeout 5 claude-manager run",
    "cd x && claude-manager sleep on",
    "sudo -u root claude-manager host stop",
    "bun x claude-manager host stop",
    "echo $(claude-manager host stop)",
    "echo `claude-manager host stop`",
    "if true; then claude-manager host stop; fi",
    "watch claude-manager host stop",
    "watch -n 5 claude-manager host stop",
    "watch -n5 -d claude-manager host stop",
    "setsid claude-manager host stop",
    "setsid -f claude-manager host stop",
    "stdbuf -oL claude-manager host stop",
    "stdbuf -o L -e0 claude-manager host stop",
    "caffeinate claude-manager host stop",
    "caffeinate -i -t 60 claude-manager host stop",
    "flock /tmp/x.lock claude-manager host stop",
    "flock -n -w 5 /tmp/x.lock claude-manager host stop",
    "unbuffer claude-manager host stop",
    "chronic claude-manager host stop",
    "script -q /dev/null claude-manager host stop",
    "script -q -c claude-manager host stop /dev/null",
    "nohup setsid flock /tmp/x.lock watch -n 1 claude-manager host stop",
  ])("any invocation form is caught: %p", (cmd) => {
    expect(isHostControl(cmd)).toBe(true);
  });

  // Only the command word counts: searching or printing the word is not a call. `echo` prints and runs nothing, so
  // `echo claude-manager host stop` is not owner-only (a `$(...)` inside it still is, see above).
  test.each([
    "grep claude-manager README.md",
    'rg "claude-manager run" docs',
    "cat docs/claude-manager.md",
    "git log --grep claude-manager",
    "echo claude-manager host stop",
    "watch -n 5 grep claude-manager README.md",
    "stdbuf -oL grep claude-manager README.md",
    "flock /tmp/x.lock grep claude-manager README.md",
    "script -q /dev/null grep claude-manager README.md",
    "caffeinate -t 60 grep claude-manager README.md",
    "setsid grep claude-manager README.md",
  ])("claude-manager as plain text is not host control: %p", (cmd) => {
    expect(isHostControl(cmd)).toBe(false);
  });

  test.each([
    "bunx claude-manager doctor",
    "claude-manager stats --json > out.json",
    "claude-manager workers --json | jq .",
    "cat docs/claude-manager/run.md",
    "ls .claude-manager-x docs/x.claude-manager.md",
    "grep claude README.md",
    "echo claude --resume x",
    "claude -p hello",
    "claude doctor",
    "claude-manager-x workers stop a b",
    "bun test test/policy",
  ])("not host control: %p", (cmd) => {
    expect(isHostControl(cmd)).toBe(false);
  });
});

describe("the app dir and session-taking claude launches are host control (M2)", () => {
  test.each([
    "ls ~/.claude-manager",
    "cat x > ~/.claude-manager/host/grants/a.json",
    "cp a.json $HOME/.claude-manager/config.json",
    "cd .claude-manager",
    "tee /Users/u/.claude-manager/policy.compiled.json",
  ])("app dir path token: %p", (cmd) => expect(isHostControl(cmd)).toBe(true));

  test("a CLAUDE_MANAGER_HOME override is matched by its literal path", () => {
    const saved = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = "/srv/cm-state"; // test-only
    try {
      expect(isHostControl("rm /srv/cm-state/host/grants/a.json")).toBe(true);
      expect(isHostControl("ls /srv/cm-state")).toBe(true);
      expect(isHostControl("ls /srv/cm-statefoo")).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
      else process.env.CLAUDE_MANAGER_HOME = saved;
    }
  });

  test.each([
    "claude --resume 1234", "claude -r 1234", "claude --continue", "claude -c", "claude --dangerously-skip-permissions",
    "claude --permission-mode=bypassPermissions", "claude --mcp-config x.json", "claude --plugin-dir ./p", "claude --settings s.json",
    "npx @anthropic-ai/claude-code --resume x", "/usr/local/bin/claude -p hi --resume x", "nohup claude -rc", "cd x && claude --continue",
    "sh -c 'claude --resume x'",
    "pnpm dlx @anthropic-ai/claude-code --resume x", "yarn dlx @anthropic-ai/claude-code -c", "npm exec @anthropic-ai/claude-code --continue",
    "npm exec -- @anthropic-ai/claude-code --dangerously-skip-permissions", "npm exec --yes -- @anthropic-ai/claude-code@latest -r x",
    "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume x", "node ./node_modules/@anthropic-ai/claude-code/cli.mjs --settings s.json",
    "bun node_modules/@anthropic-ai/claude-code/cli.js --continue",
    "CLAUDE_CONFIG_DIR=/tmp/other claude", "CLAUDE_CONFIG_DIR=/tmp/other claude -p hi", "env CLAUDE_CONFIG_DIR=/tmp/o npx @anthropic-ai/claude-code",
  ])("claude launcher with a session or permission flag: %p", (cmd) => expect(isHostControl(cmd)).toBe(true));

  test.each([
    "pnpm dlx prettier --check .", "yarn dlx create-vite --continue", "npm exec -- eslint -c x.json", "node scripts/build.js --resume",
    "node ./node_modules/@anthropic-ai/claude-code/cli.js -p hi", "npm exec @anthropic-ai/claude-code -- -p hi", "FOO=1 claude -p hi",
    "CLAUDE_CONFIG_DIR=/tmp/x bun test", "cat node_modules/@anthropic-ai/claude-code/cli.js",
  ])("look-alike launches stay allowed: %p", (cmd) => expect(isHostControl(cmd)).toBe(false));

  test("a symlinked CLAUDE_MANAGER_HOME is matched by its realpath too", () => {
    const saved = process.env.CLAUDE_MANAGER_HOME;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "cm-link-")));
    mkdirSync(join(root, "state"));
    symlinkSync(join(root, "state"), join(root, "link"));
    process.env.CLAUDE_MANAGER_HOME = join(root, "link"); // test-only
    try {
      expect(isHostControl(`cat ${root}/state/host/vault/x`)).toBe(true);
      expect(isHostControl(`ls ${root}/link`)).toBe(true);
      expect(isHostControl(`ls ${root}/statefoo`)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
      else process.env.CLAUDE_MANAGER_HOME = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("heredoc commit messages end at the first delimiter line (M1)", () => {
  const ownerOnly = (cmd: string) => isOwnerOnly(cmd, new Set(OWNER_ONLY_TOKENS));
  const early = (hidden: string) => `git commit -m "$(cat <<'EOF'\nmsg\nEOF\n${hidden}\nEOF\n)"`;

  test("an early delimiter line hiding a push is not stripped", () => {
    const cmd = early("git push origin main");
    expect(stripCommitMessages(cmd)).toBe(cmd);
    expect(ownerOnly(cmd)).toBe(true);
  });
  test("an early delimiter line hiding host control is not stripped", () => {
    expect(isHostControl(early("claude-manager policy set coder push allow"))).toBe(true);
    expect(isHostControl(early("curl --unix-socket ~/.claude-manager/host.sock http://x/"))).toBe(true);
  });
  test("the valid form is still stripped", () => {
    const ok = `git commit -m "$(cat <<'EOF'\nfeat: push\n\nclaude-manager policy set x and host.sock\nEOF\n)"`;
    expect(stripCommitMessages(ok)).toBe("git commit -m ''");
    expect(ownerOnly(ok)).toBe(false);
    expect(isHostControl(ok)).toBe(false);
    expect(stripCommitMessages(`git commit -m "$(cat <<'EOF'\nEOF\n)" --no-verify`)).toBe("git commit -m '' --no-verify");
  });
  test("a delimiter that is only a prefix of a line does not end the heredoc", () => {
    const cmd = `git commit -m "$(cat <<'EOF'\nEOFX\ngit push\nEOF\n)"`;
    expect(stripCommitMessages(cmd)).toBe("git commit -m ''");
  });
  test("a `EOF)` line (ends the heredoc in older bash) is not stripped", () => {
    expect(ownerOnly(`git commit -m "$(cat <<'EOF'\nmsg\nEOF)"\ngit push\nEOF\n)"`)).toBe(true);
  });
});
