import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commands } from "../src/commands/commands.registry.ts";
import { DEFAULT_DASHBOARD_PORT } from "../src/server/dashboard.api.ts";
import { runRemotes, type RemotesDeps } from "../src/commands/remotes.command.ts";
import { openNodesDb, principalId } from "../src/nodes/nodes.db.ts";
import type { RunSsh, SshResult } from "../src/nodes/nodes.ssh.ts";
import type { TunnelView } from "../src/nodes/nodes.view.types.ts";

let home: string, db: Database;
let sshCalls: string[][];
let out: string[], err: string[], opened: string[], kicks: number;
let hostUp: boolean;
let resolvesName: boolean;
let live: TunnelView[];
const prev = process.env.CLAUDE_MANAGER_HOME;
const STATUS = JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", nodeName: "noc", claudeSignedIn: true, dashboard: { port: 5757, running: true, localhostNames: true } });
const OLD_STATUS = JSON.stringify({ protocol: 1, nodeVersion: "3.0.0", nodeName: "noc", claudeSignedIn: true });
let status = STATUS;
const ssh: RunSsh = async (_alias, remote) => {
  sshCalls.push(remote);
  return { code: 0, stdout: remote[1] === "status" ? status : "", stderr: "", timedOut: false, authFailed: false } satisfies SshResult;
};
const deps = (over: RemotesDeps = {}): RemotesDeps => ({
  db, runSsh: ssh, bindable: () => true, // test-only: no real port binding
   env: {}, now: () => 5000, hostname: () => "laptop", platform: "linux",
  out: (l) => out.push(l), err: (l) => err.push(l), browse: (u) => opened.push(u),
  kick: async () => { kicks++; return hostUp; }, state: async () => (hostUp ? live : null),
  probe: { resolves: async () => resolvesName, defaultBrowser: async () => "com.apple.safari", findApp: () => null, platform: "darwin" }, ...over,
});
const run = (args: string[], over?: RemotesDeps) => runRemotes(args, deps(over));
const tunnels = () => db.query<{ node: string; localPort: number; remotePort: number; tunnelOn: number }, []>("SELECT node, localPort, remotePort, tunnelOn FROM remotes ORDER BY node").all();
/** The dashboard port a fresh test home resolves to (no config, no running dashboard). */
const HOME_PORT = DEFAULT_DASHBOARD_PORT;
const AGENT = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "sess-1" };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "remotes-cmd-"));
  process.env.CLAUDE_MANAGER_HOME = home;
  db = openNodesDb();
  sshCalls = []; out = []; err = []; opened = []; kicks = 0; hostUp = true; live = []; status = STATUS; resolvesName = true;
});
afterEach(() => {
  db.close();
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

describe("remotes add", () => {
  test("adds the node and a tunnel from one status call, then kicks the host", async () => {
    expect(await run(["add", "noc", "--ssh", "noc-1"])).toBe(0);
    expect(db.query("SELECT alias FROM nodes WHERE name='noc'").get()).toEqual({ alias: "noc-1" });
    const [t] = tunnels();
    expect(t).toMatchObject({ node: "noc", remotePort: 5757, tunnelOn: 1 });
    expect(t!.localPort).toBeGreaterThanOrEqual(5858);
    expect(sshCalls.filter((r) => r[1] === "status")).toHaveLength(1);
    expect(kicks).toBe(1);
    expect(out[0]).toContain(`http://noc.localhost:${t!.localPort}/`);
  });

  test("a new node without --ssh is a usage-level error and changes nothing", async () => {
    await expect(run(["add", "noc"])).rejects.toThrow(/--ssh/);
    expect(sshCalls).toEqual([]);
    expect(tunnels()).toEqual([]);
  });

  test("an old claude-manager there keeps the node, adds no tunnel, warns and exits 1", async () => {
    status = OLD_STATUS;
    expect(await run(["add", "noc", "--ssh", "noc-1"])).toBe(1);
    expect(err.join("\n")).toContain("upgrade claude-manager");
    expect(tunnels()).toEqual([]);
    expect(db.query("SELECT 1 FROM nodes WHERE name='noc'").get()).not.toBeNull();
  });

  test("a stopped host is said plainly, not an error", async () => {
    hostUp = false;
    expect(await run(["add", "noc", "--ssh", "noc-1"])).toBe(0);
    expect(err.join("\n")).toContain("host start");
  });
});

describe("owner-only", () => {
  test("an agent caller is refused on every write and nothing is touched", async () => {
    db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('noc','noc-1',1)");
    for (const args of [["add", "x", "--ssh", "x-1"], ["rm", "noc"], ["tunnel", "up", "noc"], ["open", "noc"], ["edit", "noc", "--name", "x"]]) {
      await expect(run(args, { env: AGENT })).rejects.toThrow(/owner-only/);
    }
    expect(sshCalls).toEqual([]);
    expect(opened).toEqual([]);
    expect(tunnels()).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM nodes").get()).toEqual({ n: 1 });
  });

  test("list stays readable for an agent", async () => {
    expect(await run(["list"], { env: AGENT })).toBe(0);
  });
});

describe("list, open, tunnel, rm", () => {
  beforeEach(async () => { await run(["add", "noc", "--ssh", "noc-1"]); out = []; err = []; kicks = 0; });

  test("list shows the live state and reason; --json carries hostRunning", async () => {
    const t = tunnels()[0]!;
    live = [{ name: "noc", localPort: t.localPort, remotePort: 5757, state: "reconnecting", reason: "dashboard on noc-1 is not answering", nextRetryAt: 9, outageSince: 1, latencyMs: null }];
    await run(["list"]);
    expect(out[0]).toContain("reconnecting");
    expect(out[0]).toContain("dashboard on noc-1 is not answering");
    out = [];
    await run(["list", "--json"]);
    expect(JSON.parse(out[0]!)).toMatchObject({ hostRunning: true, remotes: [{ name: "noc", state: "reconnecting", tunnelOn: true }] });
  });

  test("list with the host stopped says so", async () => {
    hostUp = false;
    await run(["list", "--json"]);
    expect(JSON.parse(out[0]!)).toMatchObject({ hostRunning: false, remotes: [{ name: "noc", state: null }] });
  });

  test("open browses the name address when it resolves; --print only prints both", async () => {
    const t = tunnels()[0]!;
    await run(["open", "noc"]);
    expect(opened).toEqual([`http://noc.localhost:${t.localPort}/?home=${HOME_PORT}`]); // the laptop dashboard port, for the remote page's back link
    expect(err).toEqual([]);
    opened = []; out = [];
    await run(["open", "noc", "--print"]);
    expect(opened).toEqual([]);
    expect(out).toEqual([`http://noc.localhost:${t.localPort}/`, `http://127.0.0.1:${t.localPort}/`]);
  });

  test("a remote that does not accept <name>.localhost gets 127.0.0.1 everywhere, with an update hint on open", async () => {
    db.run("UPDATE remotes SET localhostNames=0");
    const t = tunnels()[0]!;
    await run(["open", "noc"]);
    expect(opened).toEqual([`http://127.0.0.1:${t.localPort}/?home=${HOME_PORT}`]);
    expect(err).toEqual([`note: opening 127.0.0.1: update claude-manager on noc to use noc.localhost`]);
    out = [];
    await run(["open", "noc", "--print"]);
    expect(out).toEqual([`http://127.0.0.1:${t.localPort}/`]);
  });

  test("open falls back to 127.0.0.1 and says why when the name does not resolve for Safari", async () => {
    resolvesName = false;
    const t = tunnels()[0]!;
    await run(["open", "noc"]);
    expect(opened).toEqual([`http://127.0.0.1:${t.localPort}/?home=${HOME_PORT}`]);
    expect(err[0]).toMatch(/does not resolve noc\.localhost.*Safari on a Mac whose resolver lacks \*\.localhost/);
  });

  test("open refuses an unknown remote, and --print refuses a stopped tunnel", async () => {
    await expect(run(["open", "ghost"])).rejects.toThrow(/not found/);
    await run(["tunnel", "down", "noc"]);
    await expect(run(["open", "noc", "--print"])).rejects.toThrow(/tunnel of noc is off/);
    expect(tunnels()[0]).toMatchObject({ tunnelOn: 0 });
  });

  test("open turns a stopped tunnel on, then opens", async () => {
    await run(["tunnel", "down", "noc"]);
    opened = [];
    await run(["open", "noc"]);
    expect(tunnels()[0]).toMatchObject({ tunnelOn: 1 });
    expect(opened).toHaveLength(1);
    expect(err[0]).toMatch(/tunnel of noc was off; turning it on/);
  });

  test("open shows the real error when the tunnel cannot start", async () => {
    await run(["tunnel", "down", "noc"]);
    status = JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", claudeSignedIn: true });
    await expect(run(["open", "noc"])).rejects.toThrow(/does not report its dashboard port/);
    expect(tunnels()[0]).toMatchObject({ tunnelOn: 0 });
  });

  test("tunnel down keeps the port, up refreshes the remote port and both kick the host", async () => {
    const port = tunnels()[0]!.localPort;
    await run(["tunnel", "down", "noc"]);
    expect(tunnels()[0]).toMatchObject({ tunnelOn: 0, localPort: port });
    status = JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", claudeSignedIn: true, dashboard: { port: 6000, running: true } });
    await run(["tunnel", "up", "noc"]);
    expect(tunnels()[0]).toMatchObject({ tunnelOn: 1, localPort: port, remotePort: 6000 });
    expect(kicks).toBe(2);
  });

  test("tunnel needs up|down and a name", async () => {
    await expect(run(["tunnel", "sideways", "noc"])).rejects.toThrow(/up\|down/);
    await expect(run(["tunnel", "up"])).rejects.toThrow(/up\|down/);
  });

  test("rm removes the node and its tunnel", async () => {
    expect(await run(["rm", "noc"])).toBe(0);
    expect(tunnels()).toEqual([]);
    expect(db.query("SELECT 1 FROM nodes WHERE name='noc'").get()).toBeNull();
    expect(kicks).toBe(1);
  });
});

describe("remotes edit", () => {
  beforeEach(async () => { await run(["add", "noc", "--ssh", "noc-1"]); out = []; err = []; kicks = 0; sshCalls = []; });

  test("renames and moves the port, prints the new address and kicks the host", async () => {
    expect(await run(["edit", "noc", "--name", "office", "--port", "6100"])).toBe(0);
    expect(out).toEqual(["remote office: ssh noc-1, http://office.localhost:6100/"]);
    expect(tunnels()).toEqual([{ node: "office", localPort: 6100, remotePort: 5757, tunnelOn: 1 }]);
    expect(sshCalls).toEqual([["nodes", "label", "office"]]); // only to register the new name's label
    expect(kicks).toBe(1);
  });

  test("a new --ssh is checked on the node; with the host stopped it says when the tunnel starts", async () => {
    status = JSON.stringify({ protocol: 1, principals: [{ id: principalId(db), name: "laptop" }], claudeSignedIn: false, dashboard: { port: 5757, running: true } });
    hostUp = false;
    expect(await run(["edit", "noc", "--ssh", "noc-2"])).toBe(0);
    expect(sshCalls).toEqual([["nodes", "status", "--json"]]);
    expect(db.query("SELECT alias FROM nodes WHERE name='noc'").get()).toEqual({ alias: "noc-2" });
    expect(err.join("\n")).toContain("host start");
    expect(err.join("\n")).toContain("warning: Claude is not signed in on noc-2");
  });

  test("bad input is refused before any change", async () => {
    await expect(run(["edit", "noc", "--port", "abc"])).rejects.toThrow(/--port must be a port number/);
    await expect(run(["edit", "noc", "--port", "80"])).rejects.toThrow(/1024-65535/);
    await expect(run(["edit", "noc"])).rejects.toThrow(/nothing to change/);
    await expect(run(["edit"])).rejects.toThrow(/expects <name>/);
    await expect(run(["edit", "ghost", "--name", "x"])).rejects.toMatchObject({ reason: "not_found" });
    expect(tunnels().map((t) => t.node)).toEqual(["noc"]);
    expect(kicks).toBe(0);
  });
});

test("an unknown subcommand is exit-2 usage; help prints usage; the command is registered", async () => {
  await expect(run(["frobnicate"])).rejects.toMatchObject({ exitCode: 2 });
  expect(await run(["help"])).toBe(0);
  expect(out.join("\n")).toContain("remotes tunnel up|down");
  expect(commands.some((c) => c.name === "remotes")).toBe(true);
});
