import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { MANAGER_BY_PREFIX, type Overlay, writeOverlays } from "../src/policy/policy.overlays.ts";
import { isSecretPath } from "../src/policy/policy.eval.paths.ts";
import { writeOrder } from "../src/policy/policy.orders.ts";
import { shellCalls } from "../src/policy/policy.shell.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The rules `decide` applies beyond first.run.test.ts (which drives the installed hook): cells, lifts, sleep, errors.
useTempHome();
const { ctx, bash, call } = useProject();
const SID = "s-1";
const later = (min = 30) => new Date(Date.now() + min * 60_000).toISOString();
const main = (snap: PolicySnapshot, command: string, more: HookInput = {}) =>
  decide({ tool_name: "Bash", tool_input: { command }, cwd: ctx.project, session_id: SID, ...more }, snap, nodePolicyFs, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project });

describe("cells the owner set", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    test(`are honoured exactly with protection ${protect}, for any capability and row`, () => {
      const snap = snapshotFor(protect, { coder: { push: "allow", delete: "deny", git: "allow", test: "allow", edit: "deny", web: "ask", shell: "deny" }, unknown: { web: "deny" }, main: { read: "ask" } });
      expect(bash(snap, "coder", "git push").decision).toBe("allow");
      expect(bash(snap, "coder", "git commit -m x").decision).toBe("allow");
      expect(bash(snap, "coder", "bun test a.test.ts").decision).toBe("allow");
      expect(bash(snap, "coder", "bun test > out").decision).toBe("deny"); // a redirect is shell
      expect(bash(snap, "coder", "git push && ls").decision).toBe("deny");
      expect(bash(snap, "coder", "rm -rf x").decision).toBe("deny");
      expect(call(snap, "coder", "Edit", { file_path: "/x" })).toMatchObject({ decision: "deny", rule: "role:coder.edit" });
      expect(call(snap, "coder", "WebFetch", { url: "x" }).decision).toBe("ask"); // web is not delegated here
      for (const agent of ["Explore", undefined, "main", "constructor"]) expect(call(snap, agent, "WebSearch", {}).decision).toBe("deny");
      expect(call(snap, "reviewer", "WebSearch", {}).decision).toBe("default"); // its own row, no cell
      expect(main(snap, "", { tool_name: "Read", tool_input: { file_path: "/x" } }).decision).toBe("ask");
      expect(main(snap, "", { tool_name: "WebFetch", agent_type: "coder" }).decision).toBe("ask"); // claude --agent coder
    });
  }

  test("default on a guarded cell turns that question off", () => {
    const snap = snapshotFor("ask", { coder: { push: "default" } });
    expect(bash(snap, "coder", "git push")).toMatchObject({ decision: "default", notice: true });
    expect(bash(snap, "reviewer", "git push").decision).toBe("ask");
  });
});

describe("lifts", () => {
  const ov = (o: Partial<Overlay>): Overlay => ({ id: "o1", row: "coder", cap: "push", until: later(), by: "owner", ...o });
  const worker = (snap: PolicySnapshot, command = "git push", session_id = SID) => call(snap, "coder", "Bash", { command }, { session_id }).decision;

  test("an owner overlay lifts its row's ask, never a deny; an expired one nothing", () => {
    writeOverlays([ov({})], new Date());
    expect(worker(snapshotFor("ask"))).toBe("allow");
    expect(main(snapshotFor("ask"), "git push").decision).toBe("ask");
    expect(worker(snapshotFor("ask", { coder: { push: "deny" } }))).toBe("deny");
    writeOverlays([], new Date());
    expect(worker(snapshotFor("ask"))).toBe("ask");
  });

  test("a manager's grant lifts its own session's workers inside the delegation; outside it the owner is asked", () => {
    const scope = { delegate: { caps: ["push" as const], maxTtlMin: 120 } };
    writeOverlays([ov({ by: `${MANAGER_BY_PREFIX}${SID}` })], new Date());
    expect(worker(snapshotFor("manager", {}, scope))).toBe("allow");
    expect(worker(snapshotFor("manager", {}, scope), "git push", "s-2")).toBe("deny");
    expect(worker(snapshotFor("manager", {}, scope), "rm -rf x")).toBe("ask"); // delete isn't delegated
    expect(worker(snapshotFor("manager"))).toBe("ask");
    for (const protect of ["off", "ask"] as const) expect([protect, worker(snapshotFor(protect, { coder: { push: "ask" } }, scope))]).toEqual([protect, "ask"]); // there the owner answers
  });

  test("an owner order lifts push for the session and its workers", () => {
    writeOrder(SID, ["push"], { source: "host", now: Date.now() });
    expect(main(snapshotFor("ask"), "git push")).toMatchObject({ decision: "allow", rule: "owner-order" });
    expect(call(snapshotFor("manager"), "coder", "Bash", { command: "git push" }, { session_id: SID }).rule).toBe("order-worker:push");
    expect(main(snapshotFor("ask"), "git push && rm -rf x").decision).toBe("ask");
  });

  test("an unreadable overlays or orders file lifts nothing, decides nothing more, and is reported", () => {
    const seen: string[] = [];
    const fs = { ...nodePolicyFs, readText: () => { throw new Error("EACCES"); } };
    const r = decide({ tool_name: "Bash", tool_input: { command: "git push" }, session_id: SID }, snapshotFor("ask"), fs, {}, new Date(), (what) => void seen.push(what));
    expect(r.decision).toBe("ask");
    expect(seen).toEqual(["orders", "overlays"]);
  });
});

describe("sleep", () => {
  const asleep = (protect: "off" | "ask" | "manager") =>
    snapshotFor(protect, {}, { sleep: { since: later(-60), until: later(60), projectDir: ctx.project, maxContinues: 3, scope: "all" }, delegate: { caps: ["push"], maxTtlMin: 60 } });
  test("an ask becomes a queued deny, for main and workers; off denies nothing", () => {
    expect(main(asleep("ask"), "git push")).toMatchObject({ decision: "deny", rule: "asleep:queued:protect:push", reason: expect.stringContaining("Queued for the owner") });
    expect(bash(asleep("ask"), "coder", "rm -rf x").decision).toBe("deny");
    expect(bash(asleep("manager"), "coder", "git push").rule).toBe("to-manager:protect:push");
    expect(main(asleep("ask"), "ls").decision).toBe("default");
    expect(main(asleep("off"), "git push")).toMatchObject({ decision: "default", notice: true });
  });
});

describe("a host manager's own tools", () => {
  test("mcp__cm__ never prompts in the host's child; a worker's grant_worker asks", () => {
    const snap = snapshotFor("ask");
    const input = { tool_name: "mcp__cm__grant_worker", tool_input: {}, session_id: SID };
    expect(decide(input, snap, nodePolicyFs, { CLAUDE_MANAGER_HOST_SESSION: SID }).decision).toBe("allow");
    expect(decide({ ...input, agent_id: "a" }, snap, nodePolicyFs, { CLAUDE_MANAGER_HOST_SESSION: SID }).decision).toBe("ask");
    expect(decide({ ...input, agent_id: "a" }, snapshotFor("off"), nodePolicyFs, {}).decision).toBe("default");
  });
});

describe("shellCalls", () => {
  const argvs = (s: string) => shellCalls(s).map((c) => c.argv.join(" "));
  test.each([
    ["a 'b c' \"d e\" f\\ g", ["a b c d e f g"]],
    ["a && b || c; d | e &", ["a", "b", "c", "d", "e"]],
    ["X=1 env -u Y Z=2 sudo -u root timeout 5 nice -n 3 a b", ["a b"]],
    ["if a; then b; else c; fi", ["a", "b", "c", "fi"]],
    ["cat <<'E' | x\na; b\nE\ny", ["cat", "x", "y"]],
    ["cat <<-E\n\tz\n\tE\ny", ["cat", "y"]],
    ["echo \"$(a `b`)\" # c\nd", ["b", "a $()", "echo $()", "d"]],
    ["bash -lc 'a && b' x", ["a", "b", "bash"]],
    ["(a; (b)) && x=$((1+2)) c", ["a", "b", "c"]],
    ["a 2>&1 >/dev/null <in >>out", ["a"]],
    ["", []], ["'", [""]], ["$(", ["$()"]], ["((((", []],
  ])("%j", (text, want) => expect(argvs(text)).toEqual(want));

  test("redirect targets are files, heredoc and here-string text is not", () => {
    expect(shellCalls("a <in >out 2>err <<<word &>all")[0]).toMatchObject({ ins: ["in"], outs: ["out", "err", "all"] });
  });

  test("hostile input stays fast", () => {
    for (const s of ["(".repeat(100_000), "$(".repeat(50_000), "`".repeat(100_000), '"$('.repeat(30_000), "env ".repeat(30_000), "eval ".repeat(20_000), "a <<X\n".repeat(20_000)]) {
      const t = performance.now();
      shellCalls(s);
      expect(performance.now() - t).toBeLessThan(1000);
    }
  });
});

test.each([
  [".env", true], ["a/.env.local", true], [".envrc", true], ["prod.env", true], [".env.example", false], [".env.local.sample", false], [".env.template", false], ["src/env.ts", false],
  ["~/.ssh/id_rsa", true], ["~/.ssh/id_rsa.pub", false], ["~/.ssh/config", false], ["~/.ssh/deploy", true], ["~/.aws/credentials", true], ["server.pem", true], ["tls.key", true], ["keys.ts", false],
  [".credentials.json", true], ["gcp-service-account.json", false], ["service-account-prod.json", true], ["credentials.md", false], ["my.key.ts", false], [".environment", false],
])("isSecretPath(%j) is %p", (p, want) => expect(isSecretPath(p)).toBe(want));
