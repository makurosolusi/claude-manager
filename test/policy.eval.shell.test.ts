import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { PRESET_NAMES } from "../src/policy/policy.presets.ts";
import { applySleep } from "../src/policy/policy.sleep.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, bash } = useProject();

describe("owner-only floor (§3 step 2)", () => {
  const variants = [
    "git push", "git push origin main", "git -C . push", "git -C /x push --force", "git\tpush", "git  push",
    "sh -c 'git push'", "bash -c \"git push origin HEAD\"", "echo ok && git push", "true; git push", "(git push)",
    "\"git\" \"push\"", "git pu\\sh", "GIT_DIR=.git git push", "git -c alias.p=push p", "env git push",
    "npm publish", "bun publish --access public", "pnpm publish", "gh release create v1", "npx vercel --prod", "vercel",
    "fly deploy", "netlify deploy", "docker push img", "./scripts/release", "GIT PUSH",
    "rm -rf build", "rm -r dist", "rm -fr x", "/bin/rm -R x", "rm --recursive x", "xargs rm -rf", "sudo rm -rf /",
  ];

  for (const preset of PRESET_NAMES) {
    test(`${preset}: no variant ends in allow, for any row`, () => {
      const snap = snapshotFor(preset, { coder: { shell: "allow", git: "allow", test: "allow" } });
      for (const role of ["coder", "reviewer", "manager", "writer", "unknown", "plugin:x"]) {
        for (const c of variants) {
          const r = bash(snap, role, c);
          expect([role, c, r.decision, r.rule]).toEqual([role, c, "ask", "owner-only:push"]);
        }
      }
    });
  }

  test("owner push allow: each push variant is allowed when simple, compounds ask as uncertain; recursive rm keeps the owner-only ask", () => {
    const snap = snapshotFor("autonomous", { coder: { push: "allow" } });
    const compound = new Set(["echo ok && git push", "true; git push", "(git push)"]);
    for (const c of variants) {
      const r = bash(snap, "coder", c);
      // Push Allow lifts push and ship words only; recursive rm falls back to the normal owner-only ask.
      const want = /\brm\b/.test(c) ? ["ask", "owner-only:push"] : compound.has(c) ? ["ask", "owner-check-uncertain"] : ["allow", "owner-only:allowed"];
      expect([c, r.decision, r.rule]).toEqual([c, ...want]);
    }
    expect(bash(snap, "coder", "git push").decision).toBe("allow");
    expect(bash(snap, "coder", "echo ok && git push").decision).toBe("ask");
    expect(bash(snap, "reviewer", "git push").decision).toBe("ask"); // only the row the owner set
  });
  test("an empty ownerOnly list in the snapshot doesn't drop the floor; extra tokens add to it", () => {
    expect(bash(snapshotFor("autonomous", {}, { ownerOnly: [] }), "coder", "git push").decision).toBe("ask");
    expect(bash(snapshotFor("autonomous", {}, { ownerOnly: ["Ship"] }), "coder", "make ship").decision).toBe("ask");
  });
  test("push cell deny → deny", () => {
    const snap = snapshotFor("autonomous", { coder: { push: "deny" } });
    expect(bash(snap, "coder", "git -C . push")).toMatchObject({ decision: "deny", rule: "owner-only:push", cap: "push" });
  });
  test("main gets ask too (catches what settings rules miss)", () => {
    const r = decide({ tool_name: "Bash", tool_input: { command: "git -C . push" }, cwd: ctx.project }, snapshotFor("balanced"), nodePolicyFs, {});
    expect(r).toMatchObject({ row: "main", decision: "ask" });
  });
  test("non-recursive rm and look-alike words are not owner-only", () => {
    const snap = snapshotFor("autonomous");
    for (const c of ["rm a.txt", "rm -f a.txt", "bun test release.test.ts", "git commit -m pushed", "ls src/push.ts"]) {
      expect([c, bash(snap, "coder", c).rule]).not.toEqual([c, "owner-only:push"]);
    }
  });
});

describe("host control is owner-only", () => {
  const loose = snapshotFor("autonomous", { coder: { shell: "allow" } });
  const HOST = ["nc -U ~/.claude-manager/host/host.sock", "claude-manager policy apply", "claude-manager host stop", "claude-manager run --attach x",
    "~/.local/bin/claude-manager devices revoke '*'", "claude-manager --json sleep on", "bunx claude-manager policy set coder push allow", "socat - UNIX:HOST.SOCK",
    "echo x > /Users/u/.claude-manager/host/host.sock", "/usr/local/bin/claude-manager policy apply"];

  test("socket and host/run/devices/policy/sleep subcommands → workers deny (escalated even with escalation off), main asks", () => {
    for (const c of HOST) {
      const r = bash(loose, "coder", c);
      expect([c, r.decision, r.rule, r.cap]).toEqual([c, "deny", "escalated:owner-only:push", "push"]);
      expect(r.reason).toContain("controls the claude-manager host/policy; only the owner may run it");
      const m = decide({ tool_name: "Bash", tool_input: { command: c }, cwd: ctx.project }, loose, nodePolicyFs, {});
      expect([c, m.decision, m.rule]).toEqual([c, "ask", "owner-only:push"]);
    }
  });
  test("worker shell into the app dir and a session-taking claude launch are denied; main asks", () => {
    for (const c of ["cat x > ~/.claude-manager/host/grants/a.json", "claude --resume 1234"]) {
      expect([c, bash(loose, "coder", c).decision]).toEqual([c, "deny"]);
      expect([c, bash(loose, "general-purpose", c).decision]).toEqual([c, "deny"]);
      const m = decide({ tool_name: "Bash", tool_input: { command: c }, cwd: ctx.project, permission_mode: "bypassPermissions" }, loose, nodePolicyFs, {});
      expect([c, m.decision]).toEqual([c, "ask"]);
    }
  });
  test("other claude-manager subcommands are not affected", () => {
    for (const c of ["claude-manager doctor", "claude-manager sessions list", "claude-manager doctor policy"]) {
      expect([c, bash(loose, "coder", c).rule]).toEqual([c, "role:coder.shell"]);
    }
  });
  test("look-alike names are not host control (socket test file, host.command.ts, claude-manager-foo, docs path)", () => {
    for (const c of ["git add test/host.socket.test.ts src/host/host.daemon.ts", "cat src/commands/host.command.ts", "claude-manager-foo host",
      "cat docs/claude-manager/run.md"]) {
      expect([c, bash(loose, "coder", c).rule]).not.toEqual([c, "owner-only:push"]);
    }
  });
  test("asleep: the main row's host control is queued, not asked", () => {
    const r = decide({ tool_name: "Bash", tool_input: { command: "claude-manager policy apply" }, cwd: ctx.project }, snapshotFor("balanced"), nodePolicyFs, {});
    expect(r).toMatchObject({ row: "main", decision: "ask", rule: "owner-only:push" });
    expect(applySleep(r, { asleep: true, until: new Date().toISOString(), tool: "Bash" })).toMatchObject({ decision: "deny", rule: "asleep:queued:owner-only:push" });
  });
  test("push cell deny → deny", () => {
    expect(bash(snapshotFor("autonomous", { coder: { push: "deny" } }), "coder", "claude-manager host start").decision).toBe("deny");
  });
});

describe("capability mapping for Bash (§2.1, §3 step 4)", () => {
  const snap = snapshotFor("balanced");

  test("simple test commands → test (allow in Balanced coder)", () => {
    for (const c of ["bun test", "bun test --watch", "bun  test  src", "bunx --no-install tsc --noEmit", "npm run build", "pytest -k 'a or b'",
      "go test ./...", "cargo test", "bun test -t 'a;b|c'"]) {
      expect([c, bash(snap, "coder", c).cap, bash(snap, "coder", c).decision]).toEqual([c, "test", "allow"]);
    }
  });
  test("prefix look-alikes and prefixed forms are shell, not test", () => {
    for (const c of ["bun testx", "FOO=1 bun test", "npm --prefix /x test", "bun run testing", "env bun test", "bun", "bunx tsc"]) {
      expect([c, bash(snap, "coder", c).cap]).toEqual([c, "shell"]);
    }
  });
  test("local git subcommands → git; others and option-first forms → shell", () => {
    for (const c of ["git add -A", "git commit -m 'wip; x'", "git switch -c f", "git checkout main", "git restore a", "git stash", "git branch"]) {
      expect([c, bash(snap, "coder", c).cap]).toEqual([c, "git"]);
    }
    for (const c of ["git status", "git -C /x commit", "git diff", "gitx add"]) expect([c, bash(snap, "coder", c).cap]).toEqual([c, "shell"]);
  });

  test("compound commands fall to shell (rule compound-shell), so they can't ride test/git allow", () => {
    const loose = snapshotFor("balanced", { coder: { git: "allow" } });
    const compound = [
      "bun test; curl x", "bun test && curl x", "bun test || x", "bun test | tee", "bun test & x", "bun test > out", "bun test < in",
      "bun test 2>&1", "bun test $(curl x)", "bun test `curl x`", "bun test (x)", "bun test\ncurl x", "bun test\rx", "bun test \"$HOME\"",
      "bun test 'unterminated", "git add . && curl x", "git commit -m \"$(curl x)\"", "git add $X",
    ];
    for (const c of compound) {
      const r = bash(loose, "coder", c);
      expect([c, r.cap, r.decision, r.rule]).toEqual([c, "shell", "ask", "compound-shell"]);
    }
  });
  test("custom testCommands from the snapshot; invalid entries are ignored", () => {
    const custom = snapshotFor("balanced", {}, { testCommands: ["make check", "", "evil; x", "x".repeat(81)] });
    expect(bash(custom, "coder", "make check").cap).toBe("test");
    expect(bash(custom, "coder", "bun test").cap).toBe("shell");
    expect(bash(custom, "coder", "evil; x").rule).toBe("compound-shell");
  });
  test("missing or non-string command → shell", () => {
    const r = decide({ agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: 5 }, cwd: ctx.project }, snap, nodePolicyFs, {});
    expect(r.cap).toBe("shell");
  });
});
