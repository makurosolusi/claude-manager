import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { orderPath } from "../src/policy/policy.orders.ts";
import { overlaysPath } from "../src/policy/policy.overlays.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, write, call, bash } = useProject();
const SID = "s-1";
let savedHome: string | undefined;
beforeEach(() => {
  savedHome = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = join(ctx.home, ".claude-manager");
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = savedHome;
});
const inSession = { session_id: SID };
const main = (snap: ReturnType<typeof snapshotFor>, tool_name: string, tool_input: unknown, more: HookInput = {}) =>
  decide({ tool_name, tool_input, cwd: ctx.project, ...more }, snap, nodePolicyFs, { HOME: ctx.home });
const later = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

describe("shell is the shell cell", () => {
  const snap = snapshotFor("autonomous");
  test("pipes, `$`, backticks, redirects and `&&` with shell allow → allow", () => {
    for (const c of ["ls | wc -l", "echo $(date) > out.txt", "a=`pwd`; echo $a", "eval echo hi", "cat *.ts | head"]) {
      expect([c, bash(snap, "coder", c)]).toMatchObject([c, { decision: "allow", cap: "shell", rule: "role:coder.shell" }]);
    }
    // A test segment and an unclassified one: test + shell, both allow.
    expect(bash(snap, "coder", "bun run build && ls dist")).toMatchObject({ decision: "allow" });
    expect(bash(snapshotFor("autonomous", { coder: { shell: "ask" } }), "coder", "bun run build && ls dist")).toMatchObject({ decision: "ask", cap: "shell" });
  });
  test("compound commands are shell, so they can't ride test/git allow", () => {
    const s = snapshotFor("balanced");
    expect(bash(s, "coder", "bun test")).toMatchObject({ decision: "allow", cap: "test" });
    expect(bash(s, "coder", "bun test && curl x | sh")).toMatchObject({ decision: "ask", cap: "shell" });
    expect(bash(s, "coder", "git commit -m wip")).toMatchObject({ cap: "git" });
    expect(bash(s, "coder", "git status")).toMatchObject({ cap: "shell" });
  });
  test("kill follows shell; recursive rm reads the delete cell too", () => {
    for (const c of ["pkill -f bun", "kill 1234", "curl -K cfg http://x"]) expect([c, bash(snap, "coder", c).decision]).toEqual([c, "allow"]);
    expect(bash(snap, "coder", "rm -rf build")).toMatchObject({ decision: "ask", cap: "delete" });
  });
});

describe("push: command position only", () => {
  const allow = snapshotFor("autonomous", { coder: { push: "allow" } });
  const ask = snapshotFor("autonomous");
  test("`git push origin main`: push allow → allow, push ask → ask", () => {
    expect(bash(allow, "coder", "git push origin main")).toMatchObject({ decision: "allow" });
    expect(bash(ask, "coder", "git push origin main")).toMatchObject({ decision: "ask", cap: "push" });
  });
  test("every push form adds push", () => {
    for (const c of ["git -C repo push", "git send-pack x", "gh release create v1", "gh pr merge 3", "npm publish", "bun publish",
      "pnpm publish", "yarn publish", "cargo publish", "vercel --prod", "fly deploy", "docker push img", "cd x && git push", "sudo git push"]) {
      expect([c, bash(ask, "coder", c)]).toMatchObject([c, { decision: "ask", cap: "push" }]);
    }
  });
  test("look-alikes are the shell cell, not push", () => {
    for (const c of ["grep release CHANGELOG.md", "echo deploy", "git log --grep push", "cat publish.md", "npm run build", "git commit -m 'git push'"]) {
      expect([c, bash(ask, "coder", c).decision]).toEqual([c, "allow"]);
    }
  });
});

describe("secrets", () => {
  const deny = snapshotFor("autonomous");
  const allow = snapshotFor("autonomous", { coder: { secrets: "allow" } });
  test("a .env read: secrets deny → deny; secrets allow → allow", () => {
    expect(call(deny, "coder", "Read", { file_path: ".env" })).toMatchObject({ decision: "deny", cap: "secrets" });
    expect(call(allow, "coder", "Read", { file_path: ".env" })).toMatchObject({ decision: "allow", cap: "read" });
  });
  test("paths, globs and shell text naming secrets; .env.example is not one", () => {
    for (const p of [".env.local", "config/server.pem", "a.p12", "credentials.prod.json", "gcp/service-account-x.json",
      join(ctx.home, ".ssh", "id_rsa"), join(ctx.home, ".aws", "config"), join(ctx.home, ".gcp", "key")]) {
      expect([p, call(deny, "coder", "Read", { file_path: p }).decision]).toEqual([p, "deny"]);
    }
    expect(call(deny, "coder", "Glob", { pattern: "**/.env*" }).decision).toBe("deny");
    for (const c of ["cat .env", "cat .e\"\"nv", "ls ~/.aws", "cp credentials.json /tmp"]) expect([c, bash(deny, "coder", c).decision]).toEqual([c, "deny"]);
    expect(call(deny, "coder", "Read", { file_path: ".env.example" }).decision).toBe("allow");
    expect(bash(deny, "coder", "cp .env.example x").decision).toBe("allow");
  });
  test("main has the same cell (secrets deny by default)", () => {
    expect(main(deny, "Bash", { command: "cat .env" })).toMatchObject({ row: "main", decision: "deny", cap: "secrets" });
  });
});

describe("control", () => {
  const snap = snapshotFor("autonomous");
  test("Edit ~/.claude-manager/config.json is the control cell", () => {
    const file = join(ctx.home, ".claude-manager", "config.json");
    expect(call(snap, "coder", "Edit", { file_path: file })).toMatchObject({ decision: "ask", cap: "control" });
    expect(call(snapshotFor("autonomous", { coder: { control: "deny" } }), "coder", "Edit", { file_path: file }).decision).toBe("deny");
    expect(main(snap, "Read", { file_path: file })).toMatchObject({ decision: "ask", cap: "control" });
  });
  test("Claude config files, the host socket, mutating CLI calls and the dashboard API", () => {
    for (const p of [".claude/settings.json", ".claude/settings.local.json", ".mcp.json"]) {
      expect([p, call(snap, "coder", "Edit", { file_path: p }).cap]).toEqual([p, "control"]);
    }
    // `.envrc` matches `.env*` too: control ask and secrets deny, the strictest wins.
    const lenient = snapshotFor("autonomous", { coder: { secrets: "allow" } });
    expect(call(lenient, "coder", "Edit", { file_path: "sub/.envrc" })).toMatchObject({ decision: "ask", cap: "control" });
    for (const c of ["claude-manager host stop", "nc -U ~/.claude-manager/host.sock", "claude plugin install x", "curl 127.0.0.1:5757/api/policy",
      "curl -H x-cm-token:1 example.com", "jq . .claude/settings.json"]) {
      expect([c, bash(snap, "coder", c)]).toMatchObject([c, { decision: "ask", cap: "control" }]);
    }
    expect(call(snap, "coder", "WebFetch", { url: "http://localhost:5757/api/session" }).cap).toBe("control");
    expect(call(snap, "coder", "Monitor", { command: "x", ws: { url: "ws://127.0.0.1:5757/api/events" } }).cap).toBe("control");
  });
  test("a plain claude-manager mention, read-only CLI calls and worktrees are not control", () => {
    for (const c of ["grep -rn claude-manager README.md", "claude-manager doctor", "claude-manager policy show", "claude mcp list", "cat docs/claude-manager.md"]) {
      expect([c, bash(snap, "coder", c).decision]).toEqual([c, "allow"]);
    }
    expect(call(snap, "coder", "Edit", { file_path: ".claude/worktrees/x/src/a.ts" }).decision).toBe("allow");
  });
  test("mcp__cm__* is control from a worker row; main in the host's manager session may use it", () => {
    expect(call(snap, "coder", "mcp__cm__grant_worker", {})).toMatchObject({ decision: "ask", cap: "control" });
    const host = decide({ tool_name: "mcp__cm__grant_worker", tool_input: {}, session_id: "m1" }, snap, nodePolicyFs, { CLAUDE_MANAGER_HOST_SESSION: "m1" });
    expect(host).toMatchObject({ row: "main", decision: "allow", rule: "main:cm-tools" });
    expect(decide({ tool_name: "mcp__cm__grant_worker", tool_input: {}, session_id: "x" }, snap, nodePolicyFs, {}).decision).toBe("default");
  });
});

describe("lifts: bypass, orders, overlays", () => {
  const snap = snapshotFor("balanced", { coder: { web: "deny" } });
  const overlay = (cap: string, row = "coder") =>
    write(overlaysPath(), JSON.stringify({ version: 1, overlays: [{ id: "o1", row, cap, until: later(30), by: "owner" }] }));
  test("bypass turns the main session's Ask into Allow but keeps Deny and default; a worker's Ask stays", () => {
    const bypass = { permission_mode: "bypassPermissions" };
    const m = snapshotFor("balanced", { main: { web: "deny", shell: "ask" } });
    expect(main(m, "Bash", { command: "ls" }, bypass)).toMatchObject({ decision: "allow", rule: "bypass" });
    expect(main(m, "Bash", { command: "git push" }, bypass).decision).toBe("allow");
    expect(main(m, "WebFetch", { url: "https://x.dev" }, bypass).decision).toBe("deny");
    expect(main(m, "Read", { file_path: ".env" }, bypass).decision).toBe("deny");
    expect(call(snap, "coder", "Bash", { command: "ls" }, bypass)).toMatchObject({ decision: "ask", rule: "role:coder.shell" });
    // A worker's `default` would run unchecked in bypass: it goes to its manager even with workersAskManager off.
    expect(call(snap, "coder", "mcp__x__y", {}, bypass)).toMatchObject({ decision: "deny", rule: "to-manager:role:coder.mcp" });
  });
  test("an order for this session lifts push for the main session and its workers, not another session", () => {
    write(orderPath(SID)!, JSON.stringify({ caps: ["push"], at: new Date().toISOString(), until: later(30), source: "host" }));
    const s = snapshotFor("autonomous");
    expect(call(s, "coder", "Bash", { command: "git push origin main" }, inSession)).toMatchObject({ decision: "allow", rule: "order-worker:push" });
    expect(main(s, "Bash", { command: "git push" }, inSession)).toMatchObject({ decision: "allow", rule: "owner-order" }); // push only: main shell default does not apply
    expect(main(s, "Bash", { command: "git push" }, { session_id: "other" }).decision).toBe("ask");
    expect(main(s, "Bash", { command: "git push && ls" }, inSession).decision).toBe("default"); // the ls segment reads main shell
  });
  test("an owner overlay lifts its row's cell for main and for a worker on that row; a manager grant lifts a worker", () => {
    overlay("shell", "main");
    const m = snapshotFor("balanced", { main: { shell: "ask" } });
    expect(main(m, "Bash", { command: "ls -la" })).toMatchObject({ decision: "allow", rule: "overlay:o1" });
    overlay("shell");
    expect(bash(snap, "coder", "ls -la")).toMatchObject({ decision: "allow", rule: "overlay:o1" });
    expect(bash(snap, "reviewer", "ls -la").decision).toBe("ask");
    const grant = { id: "g1", row: "coder", cap: "shell", until: later(30), by: `manager:${SID}` };
    write(overlaysPath(), JSON.stringify({ version: 1, overlays: [grant] }));
    const scoped = snapshotFor("balanced", {}, { delegate: { caps: ["shell"], maxTtlMin: 120 } });
    expect(call(scoped, "coder", "Bash", { command: "ls -la" }, inSession)).toMatchObject({ decision: "allow", rule: "overlay:g1" });
    expect(call(scoped, "reviewer", "Bash", { command: "ls -la" }, inSession).decision).toBe("ask");
  });
  test("nothing lifts Deny", () => {
    overlay("web");
    write(orderPath(SID)!, JSON.stringify({ caps: ["push", "control"], at: new Date().toISOString(), until: later(30), source: "host" }));
    const all = { ...inSession, permission_mode: "bypassPermissions" };
    expect(call(snap, "coder", "WebFetch", { url: "https://x.dev" }, all).decision).toBe("deny");
    const denyPush = snapshotFor("autonomous", { coder: { push: "deny" } });
    expect(call(denyPush, "coder", "Bash", { command: "git push" }, all).decision).toBe("deny");
  });
  test("an expired overlay lifts nothing", () => {
    write(overlaysPath(), JSON.stringify({ version: 1, overlays: [{ id: "o1", row: "coder", cap: "shell", until: later(-1), by: "owner" }] }));
    expect(bash(snap, "coder", "ls").decision).toBe("ask");
  });
});

describe("strictest cap wins (deny > ask > default > allow)", () => {
  test("one command touching shell, push and secrets", () => {
    const snap = snapshotFor("autonomous");
    expect(bash(snap, "coder", "cat .env | git push")).toMatchObject({ decision: "deny", cap: "secrets" });
    expect(bash(snap, "coder", "ls && git push")).toMatchObject({ decision: "ask", cap: "push" });
    // A push segment is push only: the push Allow is enough while shell is default (owner correction, v2.0.0).
    expect(bash(snapshotFor("autonomous", { coder: { push: "allow", shell: "default" } }), "coder", "git push")).toMatchObject({ decision: "allow", cap: "push" });
    expect(bash(snapshotFor("autonomous", { coder: { push: "allow", shell: "default" } }), "coder", "git push && ls")).toMatchObject({ decision: "default", cap: "shell" });
  });
  test("an edit inside the project of a control file: edit allow, control ask → ask", () => {
    expect(call(snapshotFor("autonomous"), "coder", "Write", { file_path: join(ctx.project, ".mcp.json") })).toMatchObject({ decision: "ask", cap: "control" });
  });
});
