import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { MANAGER_BY_PREFIX, type Overlay, writeOverlays } from "../src/policy/policy.overlays.ts";
import { isSecretPath } from "../src/policy/policy.eval.paths.ts";
import { writeOrder } from "../src/policy/policy.orders.ts";
import { shellCalls, withScripts } from "../src/policy/policy.shell.ts";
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

const DENIED = { decision: "deny", rule: "agent:browser-answers" };

describe("the sites' camera and microphone answers (browser/permissions.json)", () => {
  const dir = () => join(appDir(), "browser");
  const file = () => join(dir(), "permissions.json");

  test("an agent's edit or shell write is refused at every level; lock and temp file too", () => {
    const paths = [file(), `${file()}.lock`, `${file()}.123.tmp`, join(dir(), "PERMISSIONS.json")];
    const commands = [`echo x > ${file()}`, `cp x ${file()}`, `mv x ${file()}`, `tee ${file()}`, `sed -i s/block/allow/ ${file()}`, `rm ${file()}.lock`, `mv ${dir()} /tmp/b`, `cp -R x ${dir()}`, `rm -rf ${dir()}`];
    for (const protect of ["off", "ask", "manager"] as const) {
      const snap = snapshotFor(protect);
      for (const path of paths) {
        for (const tool of ["Edit", "Write"]) expect([protect, path, call(snap, "coder", tool, { file_path: path })]).toMatchObject([protect, path, DENIED]);
      }
      for (const c of commands) {
        expect([protect, c, bash(snap, "coder", c)]).toMatchObject([protect, c, DENIED]);
        expect([protect, c, main(snap, c)]).toMatchObject([protect, c, DENIED]);
      }
    }
  });

  test("reading it, and the rest of the browser folder, stay free", () => {
    for (const protect of ["off", "ask"] as const) {
      const snap = snapshotFor(protect);
      expect(call(snap, "coder", "Read", { file_path: file() }).decision).toBe("default");
      expect(call(snap, "coder", "Grep", { pattern: "allow", path: dir() }).decision).toBe("default");
      for (const c of [`cat ${file()}`, `jq . ${file()}`, `ls ${dir()}`, `grep -r allow ${dir()}`, `cp ${file()} /tmp/x`, `cp x ${dir()}/shots/a.png`, `rm ${dir()}/shots/a.png`, `rm ${dir()}/permissions.txt`, `rm ${dir()}/videos/a.webm`]) {
        expect([c, main(snap, c).decision]).toEqual([c, "default"]);
      }
      // a recursive delete asks for itself under protection; it is never taken for the answers
      expect(main(snap, `rm -rf ${dir()}/videos`).rule).not.toBe(DENIED.rule);
      expect(call(snap, "coder", "Write", { file_path: join(dir(), "shots", "permissions.json") }).decision).toBe("default");
    }
  });
});

describe("the browser sessions' files (browser/sessions), where a held action's yes is kept", () => {
  const dir = () => join(appDir(), "browser");
  const sessions = () => join(dir(), "sessions");
  const file = () => join(sessions(), "b-x-1.json");

  test("an agent's edit or shell write there is refused at every level, through a link and from code too", () => {
    mkdirSync(sessions(), { recursive: true });
    symlinkSync(dir(), join(ctx.home, "browser-link"));
    const paths = [file(), `${file()}.123.tmp`, join(dir(), "SESSIONS", "B-X-1.JSON"), join(sessions(), "new.json"), join(ctx.home, "browser-link", "sessions", "b-x-1.json")];
    const named = "/Users/x/.claude-manager/browser/sessions/b.json";
    const commands = [
      `echo x > ${file()}`, `sed -i s/no/yes/ ${file()}`, `rm ${file()}`, `mv x ${file()}`, `tee ${file()}`, `mv ${sessions()} /tmp/x`, `cp -R x ${sessions()}`,
      `rm -rf ~/.claude-manager/browser`, `python3 -c "open('${named}','w')"`, `bun -e 'Bun.write("${named}", "")'`,
      `python3 -c "open(os.path.join(h, '.claude-manager', 'browser', 'permissions.json'), 'w')"`,
    ];
    for (const protect of ["off", "ask", "manager"] as const) {
      const snap = snapshotFor(protect);
      for (const path of paths) {
        for (const tool of ["Edit", "Write"]) expect([protect, path, call(snap, "coder", tool, { file_path: path })]).toMatchObject([protect, path, DENIED]);
        expect([protect, path, main(snap, "", { tool_name: "Write", tool_input: { file_path: path } })]).toMatchObject([protect, path, DENIED]);
      }
      for (const c of commands) expect([protect, c, main(snap, c)]).toMatchObject([protect, c, DENIED]);
    }
  });

  test("reading, the browser command, another home and a mention in text stay free", () => {
    for (const protect of ["off", "ask"] as const) {
      const snap = snapshotFor(protect);
      expect(call(snap, "coder", "Read", { file_path: file() }).decision).toBe("default");
      for (const c of [
        `cat ${file()}`, `jq . ${file()}`, `ls ${sessions()}`, `grep yes ${file()}`,
        "claude-manager browser list", "claude-manager browser open example.com", "claude-manager browser click @e1", "claude-manager browser close", "claude-manager browser record", "claude-manager browser shots",
        `git commit -m "keep .claude-manager/browser/sessions owner-only"`, "grep -rn browser/sessions src",
        "echo x > /tmp/x/.claude-manager/browser/sessions/b.json",
      ]) {
        expect([c, main(snap, c).decision]).toEqual([c, "default"]);
      }
      for (const path of [join(dir(), "shots", "a.png"), join(dir(), "sessions-old.txt"), "/tmp/x/.claude-manager/browser/sessions/b.json"]) {
        expect([path, call(snap, "coder", "Write", { file_path: path }).decision]).toEqual([path, "default"]);
      }
    }
  });
});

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

describe("a script handed to a shell counts for the same caps as typed directly", () => {
  const fed = (to: string, body: string) => `${to} <<'E'\n${body}\nE`;
  // Only the cap under test can refuse; a script's own shell, tests and git calls are allowed.
  const denied = (cap: string, command: string) => {
    const r = bash(snapshotFor("ask", { coder: { shell: "allow", test: "allow", git: "allow", [cap]: "deny" } }), "coder", command);
    // In the state folder another rule may refuse a nested shell before the cap does.
    return [command, r.decision === "deny" && (r.cap === cap || r.rule === "agent:tool-store")];
  };

  test.each([
    ["cat .env", "secrets"], ["cat ~/.ssh/id_rsa", "secrets"], ["cd ~/.claude-manager && cat secrets/x", "secrets"], ["claude-manager protect off", "control"], ["git push", "push"], ["rm -rf build", "delete"],
  ])("%s", (command, cap) => {
    for (const c of [command, fed("bash", command), `bash <<< '${command}'`, `trap '${command}' EXIT`, `find . -name x -exec sh -c '${command}' \\;`]) expect(denied(cap, c)).toEqual([c, true]);
    for (const c of [fed("cat > x.md", command), fed("git commit -F -", command), fed("bash", "bun test\ngit status")]) expect(denied(cap, c)).toEqual([c, false]);
  });

  test("a `cd` inside a script moves nothing after it, and one before it holds", () => {
    for (const c of [fed("cd ~/.claude-manager && bash", "cat secrets/x"), `cd ~/.claude-manager\n${fed("bash", "cd /tmp")}\ncat secrets/x`]) expect(denied("secrets", c)).toEqual([c, true]);
    const after = `${fed("bash", "cd ~/.claude-manager")}\ncat secrets/x`;
    expect(denied("secrets", after)).toEqual([after, false]);
  });

  test("a commit message with a live part stays a git call, whatever the owner set for the shell", () => {
    const snap = snapshotFor("ask", { coder: { git: "allow", shell: "deny" } });
    expect(bash(snap, "coder", "git commit -F - <<E\nfix: use `a b` here\nE").decision).toBe(bash(snap, "coder", "git commit -m x").decision);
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
    // `<>` opens for writing too.
    expect(shellCalls("printf x 1<> a; exec 3<>b; c <>d")).toMatchObject([{ argv: ["printf", "x"], ins: [], outs: ["a"] }, { ins: [], outs: ["b"] }, { ins: [], outs: ["d"] }]);
  });

  test.each([
    "stdbuf -o0 rm a", "stdbuf -i 0 -o L rm a", "setsid rm a", "ionice -c 3 -n 7 rm a", "time rm a", "time -f %e -o t rm a", "gtimeout -k 5 300 rm a",
    "timeout --signal KILL --kill-after 5 9 rm a", "nice --adjustment 5 rm a", "env --unset X --chdir /w rm a", "sudo --user u --group g rm a", "doas -u u rm a",
    "arch -arm64 rm a", "arch -arch arm64 rm a", "busybox rm a", "chronic rm a", "unbuffer rm a", "builtin rm a", "noglob rm a", "nocorrect rm a",
    "script -q /dev/null rm a", "script -c 'rm a' /dev/null", "watch -n 1 rm a", "watch 'rm a'", "parallel -j 2 rm ::: a",
  ])("a launcher is unwrapped: %s", (command) => {
    expect(argvs(command).some((c) => c === "rm a" || c === "rm ::: a")).toBe(true);
  });

  test("a launcher that joins its words or takes a script keeps the redirects", () => {
    for (const command of ["watch cat a > b", "parallel cat ::: a > b", "script -c 'cat a' > b"]) expect(shellCalls(command).flatMap((c) => c.outs)).toEqual(["b"]);
  });

  test("the file a launcher writes itself counts as written", () => {
    for (const command of ["time -o b cat a", "script -q b cat a"]) expect(shellCalls(command)).toMatchObject([{ argv: ["cat", "a"], outs: ["b"] }]);
  });

  test("what a call is given on stdin is kept as text; withScripts reads it when a shell runs it", () => {
    const calls = shellCalls("cat <<'A' > x\nrm 1\nA\nbash <<B\nrm 2\nB\nsh <<< 'rm 3'\npython3 - <<C\n$(rm 4)\nC\nfind . -exec rm 5 {} ';' -exec sh -c 'rm 6' +\ntrap 'rm 7' EXIT");
    expect(calls.map((c) => c.docs?.map((d) => [d.text, d.live]))).toEqual([[["rm 1\n", false]], [["rm 2\n", true]], [["rm 3", false]], [["$(rm 4)\n", true]], undefined, undefined]);
    expect(withScripts(calls).filter((c) => c.argv[0] === "rm").map((c) => c.argv[1])).toEqual(["2", "3", "4", "5", "6", "7"]);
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
