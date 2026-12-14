import { afterEach, describe, expect, test } from "bun:test";
import { installMethod, scanClaudeInstalls, updaterArgv } from "../src/claude/claude.installs.ts";
import { updateRemotesClaude } from "../src/claude/claude.remotes.ts";
import { CLAUDE_TESTED_FLOOR, versionRule } from "../src/claude/claude.versions.ts";
import { mapLine, newMapState } from "../src/host/chat.events.ts";
import { updaterProblem, versionOf, versionOrNull } from "../src/host/claude.update.ts";
import { afterClaudeCheck, childrenToRestart } from "../src/host/claude.version.host.ts";
import { claudeHealth } from "../src/host/health.claude.ts";
import { healthContext, type HostFacts } from "../src/host/health.context.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { applyEvent, newRecord } from "../src/host/manager.spawn.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { runNodeClaudeUpdate } from "../src/nodes/nodes.claude.command.ts";
import type { RunSsh, SshResult } from "../src/nodes/nodes.ssh.ts";
import { statusView } from "../src/server/claude.version.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { verdictText } from "../src/web/components/claude.version.card.tsx";
import { checkedText } from "../src/web/lib/claude.version.client.ts";
import { useTempHome } from "./test.home.ts";

// The tested-versions table (warn vs error), the install scan and updater choice, and the per-chat old-child note.
// Pure: no claude runs here (the fake-binary cases are in host.claude.version.test.ts).

const home = useTempHome();
const H = "/home/o"; // test-only home for path classification
const facts = (v: string | null, over: Partial<HostFacts> = {}): HostFacts => ({ claudeVersion: v, crashMaxResumes: 3, claudePath: "/home/o/.local/bin/claude", claudeCheckedAt: "2026-12-14T10:00:00.000Z", claudeReadError: null, claudeInstalls: [], ...over });
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({ ...newRecord({ id: "m1", cwd: home.home, agent: "manager" }, new Date()), ...over });
const codes = (r: ManagerRecord, f: HostFacts, platform = "darwin") => claudeHealth(r, healthContext(r, f), platform).map((w) => [w.code, w.severity]);

describe("tested-versions table", () => {
  test("slightly below the tested floor is a warning; known-breaking versions are an error; at the floor nothing", () => {
    expect(versionRule("2.1.311", "darwin")?.level).toBe("warn");
    expect(versionRule("2.1.200", "darwin")?.level).toBe("error");
    expect(versionRule("2.1.290", "win32")?.level).toBe("error");
    expect(versionRule("2.1.290", "darwin")?.level).toBe("warn");
    expect(versionRule(CLAUDE_TESTED_FLOOR, "darwin")).toBeNull();
    expect(versionRule(null)).toBeNull();
  });

  test("the banner follows the table: warn says work goes on, error says update", () => {
    const warn = claudeHealth(rec(), healthContext(rec(), facts("2.1.311")), "darwin")[0]!;
    expect(warn).toMatchObject({ code: "claude-outdated", severity: "warn", primaryAction: { verb: "claude.update" }, claude: { path: "/home/o/.local/bin/claude", checkedAt: "2026-12-14T10:00:00.000Z" } });
    expect(warn.message).toBe(`Claude Code 2.1.311 is older than the tested ${CLAUDE_TESTED_FLOOR}: it is older than the oldest tested release (${CLAUDE_TESTED_FLOOR}), and the claude-manager mod stays off. Work goes on.`);
    expect(codes(rec(), facts("2.1.200"))).toEqual([["claude-outdated", "error"]]);
    expect(codes(rec(), facts("2.1.346"))).toEqual([]);
  });

  test("a failed last check shows no outdated banner from the older value, only Re-check", () => {
    expect(codes(rec(), facts("2.1.311", { claudeReadError: "timed out after 15 s" }))).toEqual([["claude-version-unknown", "warn"]]);
    expect(claudeHealth(rec(), healthContext(rec(), facts("2.1.311", { claudeReadError: "x" })))[0]!.primaryAction.verb).toBe("claude.recheck");
  });
});

describe("installs", () => {
  test("the install method comes from where the binary really lives", () => {
    expect(installMethod("/home/o/.local/bin/claude", H, "/home/o/.local/share/claude/versions/2.1.339")).toBe("native");
    expect(installMethod("/usr/local/bin/claude", H, "/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js")).toBe("npm");
    expect(installMethod("/opt/homebrew/bin/claude", H, "/opt/homebrew/Caskroom/claude-code/2.1.339/claude")).toBe("brew");
    expect(installMethod("/srv/x/claude", H, "/srv/x/claude")).toBe("unknown");
  });

  test("each method gets its own updater, the package manager next to the binary first", () => {
    const none = () => null;
    expect(updaterArgv("/home/o/.local/bin/claude", "native", none)).toEqual(["/home/o/.local/bin/claude", "update"]);
    expect(updaterArgv("/usr/local/bin/claude", "npm", none, (p) => p === "/usr/local/bin/npm")).toEqual(["/usr/local/bin/npm", "install", "-g", "@anthropic-ai/claude-code@latest"]);
    expect(updaterArgv("/opt/homebrew/bin/claude", "brew", () => "/opt/homebrew/bin/brew", () => false)).toEqual(["/opt/homebrew/bin/brew", "upgrade", "claude-code"]);
    expect(updaterArgv("/usr/local/bin/claude", "npm", none, () => false)).toEqual(["/usr/local/bin/claude", "update"]); // no npm: the binary's own updater
  });

  test("the scan lists PATH first, then the install folders, once per path", () => {
    const have = new Set(["/a/claude", "/home/o/.local/bin/claude"]);
    const found = scanClaudeInstalls({ env: { PATH: "/a:/b:/a" }, home: H, platform: "linux", exists: (p) => have.has(p) });
    expect(found.map((i) => [i.path, i.onPath])).toEqual([["/a/claude", true], ["/home/o/.local/bin/claude", false]]);
  });

  test("an unreadable version maps to null; a spawn failure is rethrown with context, never swallowed", async () => {
    expect(await versionOrNull(versionOf(["x"], async () => ({ code: 0, out: "garbage" })), "before")).toBeNull();
    const boom = versionOf(["x"], async () => { throw new Error("EACCES"); });
    await expect(versionOrNull(boom, "reading the version before the update")).rejects.toThrow(/^reading the version before the update: x --version: EACCES$/);
  });

  test("a failing updater is explained in plain words", () => {
    expect(updaterProblem("npm ERR! code EACCES")).toContain("no permission");
    expect(updaterProblem("getaddrinfo ENOTFOUND storage.googleapis.com")).toContain("offline");
    expect(updaterProblem("Auto-updates are disabled by DISABLE_AUTOUPDATER")).toContain("turned off");
    expect(updaterProblem("something else")).toBeNull();
  });
});

describe("a running chat on an old child", () => {
  test("init's claude_code_version is recorded on the chat", () => {
    const ev = mapLine({ type: "system", subtype: "init", session_id: "m1", claude_code_version: "2.1.311", tools: [] }, newMapState());
    expect(ev).toMatchObject({ type: "meta", claudeVersion: "2.1.311" });
    const r = rec();
    applyEvent(r, { turnOpen: false, activeAt: 0, agents: new Set<string>() } as never, ev as never, new Date(), { log: () => {} });
    expect(r.claudeVersion).toBe("2.1.311");
  });

  test("the note offers Restart this chat; only running chat children older than the installed version get it", () => {
    const old = rec({ pid: 42, claudeVersion: "2.1.311" });
    expect(codes(old, facts("2.1.339"))).toEqual([["claude-child-old", "info"]]);
    expect(claudeHealth(old, healthContext(old, facts("2.1.339")))[0]!.primaryAction).toEqual({ label: "Restart this chat", verb: "connection.restart", args: {} });
    expect(codes(rec({ pid: null, claudeVersion: "2.1.311" }), facts("2.1.339"))).toEqual([]);
    expect(codes(rec({ pid: 42, claudeVersion: "2.1.311", mode: "terminal" }), facts("2.1.339"))).toEqual([]);
    expect(codes(rec({ pid: 42, claudeVersion: "2.1.339" }), facts("2.1.339"))).toEqual([]);
  });

  test("idle chats restart onto the new version once per version, never in a loop", async () => {
    const list = [rec({ id: "a", pid: 1, claudeVersion: "2.1.311" }), rec({ id: "b", pid: 2, claudeVersion: "2.1.339" }), rec({ id: "c", pid: null, claudeVersion: "2.1.311" })];
    const done = new Map<string, string>();
    expect(childrenToRestart(list, "2.1.339", done)).toEqual(["a"]);
    expect(childrenToRestart(list, "2.1.339", done)).toEqual([]);
    expect(childrenToRestart(list, "2.1.340", done)).toEqual(["a", "b"]);
    const restarted: string[][] = [];
    const pushed: string[] = [];
    const after = afterClaudeCheck({ list: () => list, push: (m) => pushed.push(m.id), restart: async (id, note) => (restarted.push([id, note]), "restarted"), version: () => "2.1.339", log: () => {} });
    after();
    after();
    await Bun.sleep(0);
    expect(restarted).toEqual([["a", "Restarted to use Claude Code 2.1.339 (was 2.1.311)"]]);
    expect(pushed).toEqual(["a", "b", "c", "a", "b", "c"]);
  });
});

describe("remote update", () => {
  afterEach(() => void delete process.env.CLAUDECODE);
  const ok = (stdout: string): SshResult => ({ code: 0, stdout, stderr: "", timedOut: false, authFailed: false });

  test("each remote runs nodes claude-update over ssh; an old release and a failure are said plainly", async () => {
    const db = openNodesDb();
    for (const n of ["noc", "lab"]) db.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'ok')", [n, `${n}-ssh`]);
    const calls: string[][] = [];
    const ssh: RunSsh = async (alias, remote) => (calls.push([alias, ...remote]), alias === "noc-ssh"
      ? ok('{"ok":true,"before":"2.1.311","after":"2.1.339","message":"Updated to 2.1.339."}\n')
      : { code: 1, stdout: "", stderr: 'unknown nodes subcommand "claude-update"', timedOut: false, authFailed: false });
    const r = await updateRemotesClaude({ db, ssh });
    db.close();
    expect(calls).toEqual([["lab-ssh", "nodes", "claude-update"], ["noc-ssh", "nodes", "claude-update"]]);
    expect(r).toEqual([
      { node: "lab", ok: false, message: "the claude-manager release on lab-ssh is too old for this; update claude-manager there first" },
      { node: "noc", ok: true, before: "2.1.311", after: "2.1.339", message: "Updated to 2.1.339." },
    ]);
  });

  test("on the node the verb is owner-only and prints one JSON line without the binary path", async () => {
    const lines: string[] = [];
    const deps = { update: async () => ({ ok: true, before: "2.1.311", after: "2.1.339", binary: "/home/o/.local/bin/claude", message: "Updated to 2.1.339.", output: "" }), print: (l: string) => lines.push(l) };
    expect(await runNodeClaudeUpdate([], deps)).toBe(0);
    expect(JSON.parse(lines[0]!)).toEqual({ ok: true, before: "2.1.311", after: "2.1.339", message: "Updated to 2.1.339." });
    await expect(runNodeClaudeUpdate(["x"], deps)).rejects.toThrow("takes no arguments");
    process.env.CLAUDECODE = "1";
    await expect(runNodeClaudeUpdate([], deps)).rejects.toThrow("owner-only");
  });
});

describe("Settings › Claude view", () => {
  const status = (over = {}) => ({ path: `${home.home}/.local/bin/claude`, version: "2.1.311", method: "native" as const, checkedAt: "2026-12-14T10:00:00.000Z", error: null, rule: versionRule("2.1.311", "darwin"), floor: CLAUDE_TESTED_FLOOR, installs: [], ...over });

  test("the verdict is a warning below the floor, danger when known-breaking, and none when fine", () => {
    expect(verdictText(status())?.tone).toBe("warning");
    expect(verdictText(status({ rule: versionRule("2.1.200", "darwin") }))?.tone).toBe("danger");
    expect(verdictText(status({ rule: null }))).toBeNull();
    expect(verdictText(status({ rule: null, error: "timed out" }))?.text).toBe("Could not read the version: timed out");
    expect(checkedText("2026-12-14T10:00:00.000Z", Date.parse("2026-12-14T10:05:00.000Z"))).toBe("Last checked 5m ago");
    expect(checkedText(null)).toBe("Not checked yet");
  });

  test("another device sees file names only; privacy mode shows ~ paths", () => {
    const s = status({ installs: [{ path: "/opt/x/claude", method: "npm", version: "2.1.339", wins: false }] });
    expect(statusView(s, false)).toMatchObject({ path: "claude", installs: [{ path: "claude" }] });
    setPrivacy(true);
    try {
      expect(statusView(s, true).path).toBe("~/.local/bin/claude");
    } finally {
      setPrivacy(false);
    }
  });
});
