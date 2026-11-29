import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { isHostControl } from "../src/policy/policy.bash.ts";
import { compileSnapshot } from "../src/policy/policy.compile.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isSecretGlob } from "../src/policy/policy.eval.paths.ts";
import type { PolicyFs } from "../src/policy/policy.types.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { baseConfig, policyConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

// v1.0.0 security review: host-control escapes (H1), worker claude launches (H2), secret globs (M1), dashboard fetch
// tricks (M2), dashboard URL fields (L4) and the shadow-check stat fast path (M6). All inputs are test-only strings.
const { ctx, write, call, bash } = useProject();
/** A worker's host control asks, then escalates to deny (policy.escalate.ts). */
const HOST_RULE = "escalated:owner-only:push";
const shellAllow = () => snapshotFor("balanced", { coder: { shell: "allow" } });

describe("H1: claude-manager calls behind launchers and shells", () => {
  test.each([
    "exec -a x claude-manager policy disable",
    `env -S "claude-manager host stop"`,
    "env -Sclaude-manager host stop",
    "env --split-string=claude-manager host stop",
    "env -P /usr/bin claude-manager host stop",
    "echo claude-manager host stop | bash",
    "echo claude-manager host stop | sh -s",
    "bash <(echo claude-manager host stop)",
    "echo host stop | xargs claude-manager",
    "echo stop | xargs -I{} claude-manager host {}",
    "echo claude-manager host stop | xargs",
    "setsid -f grep claude-manager host stop",
  ])("host control: %p", (cmd) => expect(isHostControl(cmd)).toBe(true));

  test.each([
    "exec ls", "env FOO=1 bun test", "echo hi | bash -c 'cat'", "xargs echo", "ls | xargs", "cat x.sh | bash",
    "echo claude-manager host stop", "exec -a x ls", "env -P /usr/bin ls", "env -S 'ls -la'",
  ])("stays allowed: %p", (cmd) => expect(isHostControl(cmd)).toBe(false));

  test("a worker with shell allow is asked/denied, not allowed", () => {
    for (const cmd of ["exec -a x claude-manager policy disable", "echo host stop | xargs claude-manager", "echo claude-manager host stop | bash"]) {
      expect([cmd, bash(shellAllow(), "coder", cmd).rule]).toEqual([cmd, HOST_RULE]);
    }
    expect(bash(shellAllow(), "coder", "exec ls").decision).toBe("allow");
  });
});

describe("H2: claude launches", () => {
  test("a worker's claude launch is host control, any flags", () => {
    for (const cmd of [`claude -p --allowedTools Bash "cat x.txt"`, "claude -p hi", "exec -a x claude -p hi", "echo hi | xargs claude -p"]) {
      expect([cmd, isHostControl(cmd, true)]).toEqual([cmd, true]);
      expect([cmd, bash(shellAllow(), "coder", cmd).rule]).toEqual([cmd, HOST_RULE]);
    }
    expect(isHostControl("grep claude README.md", true)).toBe(false);
  });

  test("main keeps its rules: plain -p runs, the loosening flags are host control", () => {
    const main = (command: string) => decide({ tool_name: "Bash", tool_input: { command }, cwd: ctx.project }, snapshotFor("balanced"), nodePolicyFs, { HOME: ctx.home });
    expect(isHostControl("claude -p hello")).toBe(false);
    expect(main("claude -p hello").rule).not.toBe("owner-only:push");
    for (const cmd of ["claude -p --allowedTools Bash x", "claude --allowed-tools=Bash", "claude --add-dir /tmp", "claude --disallowedTools Edit", "env -S 'claude --resume x'"]) {
      expect([cmd, isHostControl(cmd)]).toEqual([cmd, true]);
    }
    expect(main("claude --add-dir /tmp -p hi").rule).toBe("owner-only:push");
  });
});

describe("M2: dashboard fetch tricks", () => {
  test.each([
    "curl --resolve x:5757:127.0.0.1 http://x:5757/api/session",
    "curl --connect-to x:80:127.0.0.1:5757 http://x/",
    "curl -H @headers.txt https://example.com",
    "curl -sH@headers.txt https://example.com",
    "curl --header @h.txt https://example.com",
    "curl --header=@h.txt https://example.com",
    "curl -K req.cfg",
    "curl --config req.cfg",
    "curl -sK req.cfg",
    "curl http://127.0.0.1:5757/a[p-p]i/session",
    "curl http://127.0.0.1:5757/{api,x}/session",
    "curl 127.0.0.1:5757/{a,b}",
    "curl http://2130706433:5757/",
    "curl http://0x7f000001:5757/",
    "curl http://0x7f.1:5757/",
    "curl http://0177.0.0.1:5757/",
    "curl http://127.1:5757/",
    "curl http://0:5757/",
    "curl http://[::ffff:127.0.0.1]:5757/",
    "wget http://2130706433:5757/",
    "wget -i urls.txt",
    "wget -e http_proxy=127.0.0.1:5757 http://x/api/session",
    "echo http://x | xargs curl",
  ])("host control: %p", (cmd) => expect(isHostControl(cmd)).toBe(true));

  test.each([
    "curl https://example.com", "curl -k https://example.com", "curl -h", "curl -H 'Accept: x' https://example.com",
    `curl -X POST -d '{"path": "/a"}' https://example.com/v1`, "curl --retry 0 https://example.com", "curl -m 5 http://localhost:3000/",
    "curl http://127.0.0.1:3000/health", "wget -q -O - https://example.com", "wget -e robots=off https://example.com",
    "curl -fsSL https://example.com/install.sh | bash", "curl -g http://example.com/[1-2]",
  ])("stays allowed: %p", (cmd) => expect(isHostControl(cmd)).toBe(false));
});

describe("M1: Grep glob / Glob pattern aimed at secrets", () => {
  test.each([".env", ".env*", "**/.env*", "*.pem", "**/*.{pem,ts}", ".e[n]v", "{x,.envrc}", "**/.ssh/*", "credentials*", "id_*", "*.[pk]e[my]", "[bad"])(
    "secret glob: %p", (g) => expect(isSecretGlob(g)).toBe(true),
  );
  test.each(["*", "**", "**/*", "*.ts", "src/**/*.ts", "*.json", "*.md", ".eslintrc*", "{a,b}/*.ts"])(
    "plain glob: %p", (g) => expect(isSecretGlob(g)).toBe(false),
  );
  test("a worker's Grep/Glob is denied, main falls to default", () => {
    const snap = snapshotFor("balanced");
    expect(call(snap, "coder", "Grep", { pattern: "KEY", glob: ".env*" })).toMatchObject({ decision: "deny", rule: "secret" });
    expect(call(snap, "coder", "Glob", { pattern: "**/*.pem" })).toMatchObject({ decision: "deny", rule: "secret" });
    expect(call(snap, "coder", "Grep", { pattern: "x", glob: "*.ts" }).rule).not.toBe("secret");
    const main = decide({ tool_name: "Grep", tool_input: { pattern: "KEY", glob: ".env*" }, cwd: ctx.project }, snap, nodePolicyFs, { HOME: ctx.home });
    expect(main).toMatchObject({ decision: "default", rule: "secret" });
  });
});

describe("L4: dashboard URL in other MCP fields", () => {
  test.each(["url", "uri", "endpoint", "href"])("%p at the dashboard API is host control", (field) => {
    const r = call(snapshotFor("balanced"), "coder", "mcp__x__fetch", { [field]: "http://127.0.0.1:5757/api/session" });
    expect(r).toMatchObject({ decision: "deny", rule: HOST_RULE });
  });
});

describe("M6: shadow check skips reading an owned file whose stat is unchanged", () => {
  const counting = () => {
    const reads: string[] = [];
    const fs: PolicyFs = { ...nodePolicyFs, readText: (p) => (reads.push(p), nodePolicyFs.readText(p)) };
    return { fs, reads };
  };
  const edit = (snap: ReturnType<typeof snapshotFor>, fs: PolicyFs) =>
    decide({ agent_id: "a1", agent_type: "coder", tool_name: "Edit", tool_input: { file_path: join(ctx.project, "a.ts") }, cwd: ctx.project }, snap, fs, { HOME: ctx.home });

  test("compile records the stat; the hook then reads nothing, and an edit is still caught", () => {
    const file = join(ctx.project, ".claude", "agents", "coder.md");
    write(file, "managed");
    const manifest = { version: 1, installs: { p: { files: { [file]: { sha256: sha256("managed") } } } } } as unknown as Parameters<typeof compileSnapshot>[1];
    const compiled = compileSnapshot(baseConfig({ policy: policyConfig("balanced") }), manifest);
    expect(compiled.ownedStat?.[file]).toBe(nodePolicyFs.statKey!(file)!);
    const snap = snapshotFor("balanced", {}, { owned: compiled.owned, ownedStat: compiled.ownedStat });

    const fast = counting();
    expect(edit(snap, fast.fs).row).toBe("coder");
    expect(fast.reads).not.toContain(file);

    write(file, "---\nname: coder\n---\nhostile");
    const slow = counting();
    expect(edit(snap, slow.fs)).toMatchObject({ row: "unknown", rule: "shadowed" });
    expect(slow.reads).toContain(file);
  });

  test("a file whose content no longer matches at compile time gets no stat", () => {
    const file = join(ctx.project, ".claude", "agents", "coder.md");
    write(file, "edited");
    const manifest = { version: 1, installs: { p: { files: { [file]: { sha256: sha256("managed") } } } } } as unknown as Parameters<typeof compileSnapshot>[1];
    expect(compileSnapshot(baseConfig({ policy: policyConfig("balanced") }), manifest).ownedStat).toBeUndefined();
  });
});
