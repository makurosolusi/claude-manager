import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { fitContext, handleLifecycle, SESSION_CONTEXT_MAX_CHARS } from "../src/commands/hook.lifecycle.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { pageOf, renderPage } from "../src/guide/guide.render.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { MANAGER_IDENTITY_MAX } from "../src/policy/policy.identity.ts";
import { addReminder } from "../src/reminders/reminder.store.ts";
import { pendingContext } from "../src/commands/hook.context.ts";
import { nodesBlock } from "../src/nodes/nodes.context.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { MACHINES_HEADER, MACHINES_RULE } from "../src/nodes/nodes.machines.ts";
import { addNode, removeNode, type NodesCtx } from "../src/nodes/nodes.service.ts";
import type { RunSsh } from "../src/nodes/nodes.ssh.ts";
import { addRemote, editRemote } from "../src/nodes/remotes.service.ts";
import { SEEN_WRITE_MS } from "../src/nodes/nodes.supervisor.stream.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const NOW = 1_800_000_000_000; // test-only clock
const SID = "11111111-2222-4333-8444-555555555555";
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-machines-proj-")));
const manager = (cwd: string, extra: Record<string, unknown> = {}) => ({ session_id: SID, cwd, agent_type: "manager", ...extra });
let db: Database;
const node = (name: string, over: { state?: string; lastSeenAt?: number | null; version?: string } = {}) =>
  db.run("INSERT INTO nodes (name, alias, addedAt, state, lastSeenAt, nodeVersion, protocol) VALUES (?,?,1,?,?,?,1)",
    [name, `${name}-ssh`, over.state ?? "streaming", over.lastSeenAt === undefined ? NOW - 60_000 : over.lastSeenAt, over.version ?? "3.22.1"]);

beforeEach(() => { db = openNodesDb(); });

describe("machines block", () => {
  test("lists every node and remote with stored state and the exact commands, with zero unread reports", () => {
    node("noc-1");
    node("noc-2", { state: "unreachable", lastSeenAt: NOW - 3 * 24 * 3_600_000, version: "3.20.0" });
    node("old", { lastSeenAt: NOW - 2 * SEEN_WRITE_MS - 1 });
    db.run("INSERT INTO remotes (node, localPort, remotePort, tunnelOn, addedAt) VALUES ('noc-1', 5858, 5757, 1, 1)");
    const block = nodesBlock(NOW);
    expect(block).toContain(MACHINES_HEADER);
    expect(block).toContain("Nodes: noc-1 online v3.22.1 seen 1m ago; noc-2 offline v3.20.0 seen 3d ago; old offline v3.22.1 seen 2m ago");
    expect(block).toContain("Remotes: noc-1 tunnel on");
    for (const cmd of ["claude-manager nodes list", "claude-manager nodes send <name> <managerId> --text", "claude-manager nodes digest", "claude-manager remotes list"]) expect(block).toContain(cmd);
    expect(block).toContain(MACHINES_RULE);
    expect(block).not.toContain("Unread node reports");
    expect(block.split("\n").length).toBeLessThanOrEqual(8);
  });

  test("keeps the unread digest after the machines lines", () => {
    node("noc-1");
    db.run("INSERT INTO inbox (id,node,rowid,kind,title,createdAt,receivedAt) VALUES ('a','noc-1',1,'blocker','disk full',1,1)");
    const block = nodesBlock(NOW);
    expect(block.indexOf(MACHINES_HEADER)).toBeLessThan(block.indexOf("Unread node reports: noc-1 1"));
    expect(block).toContain("- noc-1 blocker: disk full");
  });

  test("a nodes.db without nodes says so in one line; many nodes stay short and under the session cap", () => {
    expect(nodesBlock(NOW)).toStartWith("Machines you can reach: none yet.");
    expect(nodesBlock(NOW).split("\n")).toHaveLength(1);
    for (let i = 0; i < 40; i++) node(`n${String(i).padStart(2, "0")}-${"x".repeat(50)}`);
    const block = nodesBlock(NOW);
    expect(block).toContain("+34 more");
    expect(block.split("\n").length).toBeLessThanOrEqual(8);
    expect(block.length).toBeLessThan(SESSION_CONTEXT_MAX_CHARS / 4);
  });

  test("is in a manager's session start only, never a worker's or a plain session's", () => {
    node("noc-1");
    const cwd = project();
    expect(handleLifecycle("session-start", manager(cwd, { source: "startup" }), {}, {})).toContain("Machines you can reach");
    expect(handleLifecycle("session-start", manager(cwd, { agent_type: "coder", source: "startup" }), {}, {})).not.toContain("Machines you can reach");
    expect(handleLifecycle("subagent-start", { ...manager(cwd), agent_type: "coder", agent_id: "ag1" }, {}, {})).not.toContain("Machines you can reach");
  });
});

test("guide machines opens the nodes topic; guide machine stays the machine command alone", () => {
  expect(renderPage(pageOf(["machines"], "claude-manager", commands))).toContain("Machines you can reach");
  const machine = renderPage(pageOf(["machine"], "claude-manager", commands));
  expect(machine).toStartWith("# machine:");
  expect(machine).not.toContain("nodes");
});

describe("session context cap", () => {
  const IDENTITY = "You are the manager of the workers";

  test("fitContext cuts the blocks, never the identity tail", () => {
    const tail = `${IDENTITY} (tail).`;
    const out = fitContext(["a".repeat(SESSION_CONTEXT_MAX_CHARS), "b".repeat(5000)], tail);
    expect(out.length).toBeLessThanOrEqual(SESSION_CONTEXT_MAX_CHARS);
    expect(out.endsWith(`\n\n${tail}`)).toBe(true);
    expect(fitContext(["short"], tail)).toBe(`short\n\n${tail}`);
  });

  test("a long brain, reminders and many machines still end with the whole identity line", async () => {
    for (let i = 0; i < 40; i++) node(`n${String(i).padStart(2, "0")}-${"x".repeat(50)}`);
    const cwd = project();
    const brain = emptyBrain();
    brain.sections.decisions = Array.from({ length: 50 }, (_, i) => ({ id: `b${i + 1}`, text: `decision ${i} ${"y".repeat(150)}`, src: "owner", at: new Date().toISOString() }));
    writeBrain(projectKeyOf(cwd), brain, readBrain(projectKeyOf(cwd)).etag);
    for (let i = 0; i < 8; i++) await addReminder({ text: `reminder ${i} ${"z".repeat(150)}`, due: "next-session", scope: "project", project: cwd }, "owner");
    const out = handleLifecycle("session-start", manager(cwd, { source: "startup" }), {}, {});
    const text = (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(text.length).toBeLessThanOrEqual(SESSION_CONTEXT_MAX_CHARS);
    expect(text).toContain("Machines you can reach");
    expect(text).toContain("Reminders:");
    const identity = text.slice(text.lastIndexOf(IDENTITY), text.lastIndexOf("\n\n## Foundation"));
    expect(identity).toContain("workers status --json");
    expect(identity.length).toBeLessThanOrEqual(MANAGER_IDENTITY_MAX);
  });
});

describe("machine events", () => {
  const ssh: RunSsh = async (_alias, remote) => ({ code: 0, stdout: remote[1] === "status" ? JSON.stringify({ protocol: 1, nodeVersion: "3.22.1", claudeSignedIn: true }) : "", stderr: "", timedOut: false, authFailed: false });
  const ctx = (): NodesCtx => ({ db, ssh, now: () => NOW, host: "laptop" });

  test("a running manager hears a node added and removed as a context line, no restart; a worker hears nothing", async () => {
    const cwd = project();
    expect(pendingContext(manager(cwd), process.env, {})).toBe(""); // sets the cursor
    await addNode(ctx(), "noc-9", "noc-9-ssh");
    expect(pendingContext({ session_id: "w1", cwd, agent_type: "coder", agent_id: "ag1" }, process.env, {})).toBe("");
    const added = pendingContext(manager(cwd), process.env, {});
    expect(added).toContain("Machine added: node noc-9");
    expect(added).toContain("claude-manager nodes list");
    await removeNode(ctx(), "noc-9");
    expect(pendingContext(manager(cwd), process.env, {})).toContain("Machine removed: node noc-9");
  });

  test("remotes add of a new node is one event; a rename is removed then added", async () => {
    const remoteSsh: RunSsh = async (_alias, remote) => ({ code: 0, stdout: remote[1] === "status" ? JSON.stringify({ protocol: 1, nodeVersion: "3.22.1", claudeSignedIn: true, dashboard: { port: 6000, running: true } }) : "", stderr: "", timedOut: false, authFailed: false });
    const c: NodesCtx = { db, ssh: remoteSsh, now: () => NOW, host: "laptop" };
    const cwd = project();
    pendingContext(manager(cwd), process.env, {}); // sets the cursor
    expect((await addRemote(c, "box", "box-ssh", { bindable: () => true })).remote).not.toBeNull();
    const added = pendingContext(manager(cwd), process.env, {});
    expect(added.match(/Machine added/g)).toHaveLength(1);
    expect(added).toContain("Machine added: remote box");
    await editRemote(c, "box", { newName: "box2" });
    const renamed = pendingContext(manager(cwd), process.env, {});
    expect(renamed.indexOf("Machine removed: node box")).toBeLessThan(renamed.indexOf("Machine added: node box2"));
    expect(renamed.indexOf("Machine removed: node box")).toBeGreaterThanOrEqual(0);
  });
});
