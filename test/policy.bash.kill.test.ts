import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_DELEGATE_CAPS } from "../src/policy/policy.delegation.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isHostControl } from "../src/policy/policy.bash.ts";
import { isKillFloor } from "../src/policy/policy.bash.kill.ts";
import { segments } from "../src/policy/policy.bash.segments.ts";
import { dashboardSession as readDashSession, protectedPids, type PgrepLookup, type PsLookup } from "../src/policy/policy.kill.pids.ts";
import { isClaudeConfigCall } from "../src/policy/policy.bash.claudecfg.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const { ctx, call } = useProject();
const MGR = "mgr-1"; // test-only manager session id
const loose = () => snapshotFor("autonomous", { coder: { shell: "allow" }, main: { shell: "allow" } }, { delegate: { enabled: true, caps: [...DEFAULT_DELEGATE_CAPS] } });
// test-only pids: nothing is ever signalled, these only feed the matcher
const HOST_PID = 40001, MANAGER_PID = 40002, DASH_PID = 40003, CLAUDE_PID = 40004, OTHER_PID = 40005;
const PS: Record<number, string> = {
  [CLAUDE_PID]: "/Users/x/.local/share/claude/versions/2.1.300 --print",
  [OTHER_PID]: "/usr/bin/python3 server.py",
  40006: "claude-manager mcp serve --manager abc",
  40007: "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js",
  40008: "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder",
};
// test-only process tree: the hook (SELF) runs under the Claude Code session SESSION, which started a shell, the
// agent's own QA dashboard, a nested `claude -p` and even a host; the owner's dashboard (DASH_PID) is not under it.
const SESSION = 50000, SELF = 50001, SHELL = 50002, OWN_DASH = 50003, NESTED = 50004, OWN_HOST = 50005, OWN_PY = 50006;
// M7: own children that match CLAUDE_CMD_RE but are no dashboard, a dashboard another session registered, a plain server
const OWN_MCP = 50007, OWN_HOOK = 50008, OTHER_DASH = 50009, OWN_BUN = 50010, REUSED = 50011, OWN_CM_DASH = 50012;
const TREE: Record<number, [number, string]> = {
  [SESSION]: [1, "claude --resume abc"],
  [SELF]: [SESSION, "claude-manager hook pre-tool-use"],
  [SHELL]: [SESSION, "/bin/zsh -c bun run src/cli.ts dashboard --port 4100"],
  [OWN_DASH]: [SHELL, "bun run src/cli.ts dashboard --port 4100"],
  [NESTED]: [SHELL, "claude -p hello"],
  [OWN_HOST]: [SHELL, "claude-manager host serve"],
  [OWN_PY]: [SHELL, "/usr/bin/python3 server.py"],
  [DASH_PID]: [1, "claude-manager dashboard"],
  [OWN_MCP]: [SESSION, "claude-manager mcp serve --manager abc"],
  [OWN_HOOK]: [SESSION, "claude-manager hook sleep"],
  [OTHER_DASH]: [SHELL, "claude-manager dashboard --port 4200"],
  [OWN_BUN]: [SHELL, "bun run server.ts"],
  [REUSED]: [SHELL, "claude-manager mcp serve"], // a stale dashboard registry pid now reused by another process
  [OWN_CM_DASH]: [SHELL, "claude-manager dashboard --port 4300"],
};
const MY_SESSION = "sess-mine"; // test-only session ids
const DASH_SESSIONS: Record<number, string | null> = { [OWN_DASH]: MY_SESSION, [OWN_CM_DASH]: null, [OTHER_DASH]: "sess-other", [REUSED]: MY_SESSION };
const dashboardSession = (pid: number) => DASH_SESSIONS[pid];
const fakePs: PsLookup = () => new Map([
  ...Object.entries(PS).map(([p, c]) => [Number(p), { ppid: 1, command: c }] as const),
  ...Object.entries(TREE).map(([p, [ppid, command]]) => [Number(p), { ppid, command }] as const),
]);
const hostPids = () => new Set([HOST_PID, MANAGER_PID, OWN_HOST]);
const dashboardPids = () => new Set([DASH_PID, OWN_DASH, OTHER_DASH, REUSED, OWN_CM_DASH]);
// test-only process names, matched like `pgrep -i` (substring of the name)
const NAMES: Record<number, string> = { [CLAUDE_PID]: "2.1.300", [OTHER_PID]: "python3", 40008: "finder" };
const fakePgrep: PgrepLookup = (pattern) => {
  const ws = pattern.split("|");
  return Object.entries(NAMES).filter(([, n]) => ws.some((w) => n.includes(w))).map(([p]) => Number(p));
};
const floor = (cmd: string, ps: PsLookup = fakePs, pgrep: PgrepLookup = fakePgrep, self = SELF) =>
  isKillFloor(cmd.toLowerCase(), { ps, hostPids, dashboardPids, dashboardSession, pgrep, self, sessionId: MY_SESSION });

const POSITIVE = [
  "pkill claude", "pkill -f claude-code", "killall claude", "pkill node", "killall bun", "pkill -9 bunx", "sudo pkill claude",
  "pgrep claude | xargs kill", "pgrep -f claude-manager | xargs -n1 kill -9", "pgrep node | xargs kill", "sh -c 'pkill claude'",
  "kill -1", "kill 0", "kill -9 -1", "kill -- -123", "kill -TERM -4567", "kill -s KILL -1",
  `kill ${HOST_PID}`, `kill -9 ${MANAGER_PID}`, `kill ${DASH_PID}`, `kill ${OTHER_PID} ${HOST_PID}`, `kill ${CLAUDE_PID}`,
  "kill 40006", "kill -15 40007", `echo hi; kill ${CLAUDE_PID}`, `/bin/kill ${HOST_PID}`, `timeout 5 kill ${HOST_PID}`,
  // M1: patterns that never spell "claude"
  "pkill -f 'host serve'", "pkill -f cli.ts", "pkill -f 'c.aude'", "killall -m 'cl.*'", "pkill -f anthropic", "pkill c.aude",
  "killall -r x", "pkill --full x", "pkill --regex=x y", "pkill -9f x", "pgrep -f x | xargs kill", 'pkill -f "bun run dev"',
  "pkill 2.1", "pkill 300", // plain name whose pgrep match is a Claude process
  // M2: launcher flags that take a value, and pid-less kills fed by xargs
  "xargs -n 1 kill", "xargs -I {} kill {}", "xargs kill", "pgrep python | xargs kill", `nice -n 5 kill ${HOST_PID}`,
  `sudo -u bip kill ${CLAUDE_PID}`, `doas -u x kill -9 ${MANAGER_PID}`, `ionice -c 3 kill ${HOST_PID}`, `taskset -c 1 kill ${HOST_PID}`,
  `stdbuf -o 0 kill ${HOST_PID}`, `chrt -o 0 kill ${HOST_PID}`, "sudo -u bip pkill -f x", "nice -n 5 pkill 300",
  // M-a: flags that select processes without a name; a flag value is never read as a name
  "pkill -P 123", "pkill -u bip", "pkill -U bip", "pkill -g 5", "pkill -G 5", "pkill -s 12", "pkill -t ttys001", "pkill -v python",
  "pkill -F x.pid", "pkill --parent 1", "pkill --euid bip", "pkill --uid 0", "pkill --pgroup 5", "pkill --session 1",
  "pkill --terminal tty1", "pkill --inverse python", "pkill --pidfile x.pid", "killall -u bip", "killall -v python", "pkill -9u bip",
  "pgrep -P 1 | xargs kill", "pgrep -u bip python | xargs kill", "pgrep -v python | xargs kill", "killall -s nosig python",
  "pkill --signal nosig python", "pkill -", "pkill --exact python",
  // M-b: quotes or a backslash inside the kill word
  `ki''ll ${CLAUDE_PID}`, `k\\ill ${HOST_PID}`, `pk""ill claude`,
  // minor 3: `+pid`, padded pids, and arguments that are no option, pid or job
  `kill +${HOST_PID}`, `kill ' ${HOST_PID} '`, `kill -9 +${CLAUDE_PID}`, "kill +0", "kill ' 0 '", "kill foo", "kill {}", "kill 12x",
  // m1: a pid `ps -p` does not list (not running) is guarded: nothing is lost, and a reused pid is never guessed
  "kill 99999", "kill -0 99999",
];
const NEGATIVE = [
  "kill %1", "kill $!", `kill ${OTHER_PID}`, `kill -9 ${OTHER_PID}`,
  "pkill python", "killall Finder", "pkill -TERM python", "pkill -sigusr1 python", "pkill -x python", "pkill nomatch",
  "pgrep claude", "echo kill claude", "grep -r kill src", "bun test", "kill -l",
  `nice -n 5 kill ${OTHER_PID}`, `sudo -u bip kill ${OTHER_PID}`, `xargs -n 1 kill ${OTHER_PID}`,
  `kill +${OTHER_PID}`, `kill " ${OTHER_PID} "`, `ki''ll ${OTHER_PID}`,
  "pkill -i python", "pkill -I python", "pkill -n python", "pkill -o -x python", "pkill -il python", "pkill -c -e -q python",
  "pkill -l -a python", "killall -s term python", "killall -s 9 python", "pkill --signal term python", "pkill --signal=9 python",
  "pkill -- python",
];

describe("kill floor rows", () => {
  test("each §8.4 row matches", () => {
    for (const c of POSITIVE) expect([c, floor(c)]).toEqual([c, true]);
  });
  test("look-alikes and non-Claude kills stay unchanged", () => {
    for (const c of NEGATIVE) expect([c, floor(c)]).toEqual([c, false]);
  });
  test("a failed or timed-out ps lookup fails safe", () => {
    expect(floor(`kill ${OTHER_PID}`, () => null)).toBe(true);
  });
  test("a failed pgrep for a plain name fails safe; one pgrep covers every name", () => {
    expect(floor("pkill python", fakePs, () => null)).toBe(true);
    const seen: string[] = [];
    floor("pkill python; killall finder", fakePs, (p) => (seen.push(p), []));
    expect(seen).toEqual(["python|finder"]);
    seen.length = 0;
    for (const c of ["kill %1", `kill ${OTHER_PID}`, "pkill -f x", "pkill claude"]) floor(c, fakePs, (p) => (seen.push(p), []));
    expect(seen).toEqual([]);
  });
  test("real pgrep: a name nothing runs under matches no pid", () => {
    expect(isKillFloor("pkill zz-no-such-proc-cm", { ps: fakePs, hostPids })).toBe(false);
  });
  test("ps is spawned only when a kill names a pid outside the host and manager set", () => {
    let calls = 0;
    const spy: PsLookup = () => (calls++, fakePs());
    for (const c of ["bun test", "git status", "echo killer", "pkill claude", "kill %1", `kill ${HOST_PID}`, "ls skill/"]) floor(c, spy);
    expect(calls).toBe(0);
    floor(`kill ${OTHER_PID}`, spy);
    expect(calls).toBe(1); // `ps -p` only: nothing guarded, so no full tree
    floor(`kill ${OWN_DASH}`, spy);
    expect(calls).toBe(3); // a guarded pid adds the full `ps -ax` for its ancestry
  });
  test("segments keep a quoted pattern as one word and re-read a quoted script", () => {
    expect(segments('pkill -f "bun run dev"')).toEqual([["bun", "run", "dev"], ["pkill", "-f", "bun run dev"]]);
    expect(segments("pgrep x | xargs kill; kill 1")).toEqual([["pgrep", "x"], ["xargs", "kill"], ["kill", "1"]]);
  });
});

describe("own processes of the calling session", () => {
  test("the agent's own background dashboard and other children may be stopped", () => {
    for (const c of [`kill ${OWN_DASH}`, `kill -9 ${OWN_DASH}`, `kill -TERM ${OWN_DASH} ${OWN_PY}`, `kill ${SHELL}`]) expect([c, floor(c)]).toEqual([c, false]);
  });
  test("the owner's dashboard, which this session did not start, is still host control", () => {
    expect(floor(`kill ${DASH_PID}`)).toBe(true);
    expect(floor(`kill ${OWN_DASH} ${DASH_PID}`)).toBe(true);
  });
  test("the host and manager pids stay host control even as descendants", () => {
    expect(floor(`kill ${OWN_HOST}`)).toBe(true);
  });
  test("a nested claude session, the session itself and its ancestors stay host control", () => {
    for (const c of [`kill ${NESTED}`, `kill ${SESSION}`]) expect([c, floor(c)]).toEqual([c, true]);
  });
  test("pkill/killall patterns are never exempt, even when they only match own processes", () => {
    const own: PgrepLookup = () => [OWN_DASH];
    for (const c of ["pkill python3", "killall bun", 'pkill -f "src/cli.ts dashboard"']) expect([c, floor(c, fakePs, own)]).toEqual([c, true]);
  });
  test("M7: own claude-manager children that are no dashboard stay host control", () => {
    for (const c of [`kill ${OWN_MCP}`, `kill -9 ${OWN_HOOK}`, `kill ${REUSED}`, `kill ${OWN_DASH} ${OWN_MCP}`]) expect([c, floor(c)]).toEqual([c, true]);
  });
  test("M7: an own dashboard is allowed unless another session registered it; a plain own server is allowed", () => {
    for (const c of [`kill ${OWN_CM_DASH}`, `kill ${OWN_BUN}`, `kill ${OWN_DASH} ${OWN_BUN}`]) expect([c, floor(c)]).toEqual([c, false]);
    expect(floor(`kill ${OTHER_DASH}`)).toBe(true);
    const unknownSession = isKillFloor(`kill ${OTHER_DASH}`, { ps: fakePs, hostPids, dashboardPids, dashboardSession, pgrep: fakePgrep, self: SELF, sessionId: null });
    expect(unknownSession).toBe(false); // no caller session id: same-session descendancy decides
    const noEntry = isKillFloor(`kill ${OWN_DASH}`, { ps: fakePs, hostPids, dashboardPids, dashboardSession: () => undefined, pgrep: fakePgrep, self: SELF, sessionId: MY_SESSION });
    expect(noEntry).toBe(true);
  });
  test("a failed ps or a hook outside any Claude session fails safe", () => {
    expect(floor(`kill ${OWN_DASH}`, () => null)).toBe(true);
    expect(floor(`kill ${OWN_DASH}`, fakePs, fakePgrep, 99999)).toBe(true);
  });
});

describe("protected pids from state", () => {
  test("host.pid, manager records and the dashboard registry; never throws", () => {
    expect(protectedPids().has(HOST_PID)).toBe(false);
    mkdirSync(join(home.app, "host"), { recursive: true });
    mkdirSync(join(home.app, "run", "dashboards"), { recursive: true });
    writeFileSync(join(home.app, "host", "host.pid"), `${HOST_PID}\n`);
    writeFileSync(join(home.app, "host", "state.json"), JSON.stringify({ version: 1, managers: [{ pid: MANAGER_PID }, { pid: null }], pins: {} }));
    writeFileSync(join(home.app, "run", "dashboards", `${DASH_PID}.json`), "{}");
    expect([HOST_PID, MANAGER_PID, DASH_PID].map((p) => protectedPids().has(p))).toEqual([true, true, true]);
    expect([readDashSession(DASH_PID), readDashSession(OTHER_PID)]).toEqual([null, undefined]);
    writeFileSync(join(home.app, "run", "dashboards", `${OTHER_PID}.json`), JSON.stringify({ agentSession: MY_SESSION }));
    expect(readDashSession(OTHER_PID)).toBe(MY_SESSION);
    writeFileSync(join(home.app, "host", "state.json"), "{ broken");
    expect(protectedPids().has(HOST_PID)).toBe(true);
    expect(isHostControl(`kill ${MANAGER_PID}`)).toBe(true); // broken state: ps still guards it (m1: the pid is not running)
    expect(isHostControl(`kill ${HOST_PID}`)).toBe(true);
  });
  test("real ps: this test runner is not a Claude process", () => {
    expect(isHostControl(`kill ${process.pid}`)).toBe(false);
  });
});

describe("as host control", () => {
  test("isHostControl carries the rows and claude purge", () => {
    for (const c of [
      "pkill claude", "kill -1", "pgrep claude | xargs kill", "claude purge .", "claude purge --all --yes", "claude project purge /x",
      "claude --verbose purge", "claude -d project purge /x", "claude --debug plugin install x", 'pkill -f "bun run dev"', "xargs -n 1 kill",
      "pk''ill claude", "k\\ill -1", "pkill -u bip", "kill foo",
    ]) {
      expect([c, isHostControl(c)]).toEqual([c, true]);
    }
    for (const c of ["kill %1", "kill $!", "claude --help purge", "claude purge -h", "echo claude purge", "claude --verbose plugin list"]) {
      expect([c, isHostControl(c)]).toEqual([c, false]);
    }
  });
  test("isClaudeConfigCall skips global flags", () => {
    expect(isClaudeConfigCall(["--verbose", "purge"])).toBe(true);
    expect(isClaudeConfigCall(["--verbose", "mcp", "--scope", "remove", "x"])).toBe(true);
    expect(isClaudeConfigCall(["--verbose", "mcp", "list"])).toBe(false);
  });
  test("a worker is denied, main is asked", () => {
    for (const command of ["pkill claude", "claude purge .", "kill -9 -1"]) {
      expect([command, call(loose(), "coder", "Bash", { command }).decision]).toEqual([command, "deny"]);
      const m = decide({ tool_name: "Bash", tool_input: { command }, cwd: ctx.project, session_id: MGR }, loose(), nodePolicyFs, { HOME: ctx.home });
      expect([command, m.decision, m.rule]).toEqual([command, "ask", "owner-only:push"]);
    }
  });
});
