import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { type LaptopDeps, runLaptop } from "../src/nodes/nodes.laptop.ts";
import type { RunSsh, SshResult } from "../src/nodes/nodes.ssh.ts";
import { getThread, resetTurns } from "../src/nodes/nodes.threads.ts";
import { offer } from "../src/nodes/nodes.wake.gate.ts";

let home: string, db: Database, clock: number;
let calls: { alias: string; remote: string[] }[];
let answer: (remote: string[]) => Partial<SshResult>;
let out: string[], err: string[];
const prev = process.env.CLAUDE_MANAGER_HOME;
const ssh: RunSsh = async (alias, remote) => {
  calls.push({ alias, remote });
  return { code: 0, stdout: "", stderr: "", timedOut: false, authFailed: false, ...answer(remote) };
};
const deps = (over: LaptopDeps = {}): LaptopDeps => ({
  db, runSsh: ssh, env: {}, now: () => clock, sleep: async (ms) => { clock += ms; }, hostname: () => "laptop", out: (l) => out.push(l), err: (l) => err.push(l), platform: "linux",
  identity: () => ({ label: "air-malik · claude-manager", machine: "air-malik", project: "claude-manager", managerId: "lm1" }), ...over,
});
const run = (args: string[], over?: LaptopDeps) => runLaptop("reply", args, deps(over));
const AGENT = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "lm1" };
const addNode = (name: string) => db.run("INSERT INTO nodes (name, alias, addedAt) VALUES (?,?,1)", [name, `${name}-1`]);
const addReport = (id: string, over: { node?: string; thread?: string | null; managerId?: string | null; title?: string } = {}) =>
  db.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt,managerId,label,thread) VALUES (?,?,1,'ask',?,'b','[]',1,?,?,?,?)",
    [id, over.node ?? "noc", over.title ?? "Which port?", clock, over.managerId === undefined ? "m9" : over.managerId, "noc · app", over.thread ?? null]);
const arg = (remote: string[], flag: string) => remote.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1) ?? remote[remote.indexOf(flag) + 1];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nodes-reply-"));
  process.env.CLAUDE_MANAGER_HOME = home;
  db = openNodesDb();
  calls = []; out = []; err = []; answer = () => ({}); clock = 10_000;
  addNode("noc");
});
afterEach(() => {
  db.close();
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

test("reply sends nodes inbound with the thread, the quoted title, the sender header and masked text", async () => {
  addReport("r1");
  expect(await run(["r1", "--text", "use 8080 key=sk-ant-abcdefghijklmnopqrstuvwxyz0123"])).toBe(0);
  const remote = calls[0]!.remote;
  expect(remote.slice(0, 2)).toEqual(["nodes", "inbound"]);
  expect(arg(remote, "--thread")).toBe("r1");
  expect(arg(remote, "--manager")).toBe("m9");
  expect(arg(remote, "--title")).toBe("Which port?");
  const text = arg(remote, "--text")!;
  expect(text).toContain('[From manager "air-malik · claude-manager"');
  expect(text).toContain('Re: "Which port?" [thread r1]');
  expect(text).toContain("use 8080");
  expect(text).not.toContain("sk-ant-abcdefghij");
  expect(db.query("SELECT 1 FROM replies WHERE thread='r1' AND byOwner=0").get()).not.toBeNull();
});

test("the thread of a report that continues one is that thread's id", async () => {
  addReport("r2", { thread: "r1" });
  await run(["r2", "--text", "ok"]);
  expect(arg(calls[0]!.remote, "--thread")).toBe("r1");
});

test("an agent is refused at the sixth automatic turn; only the owner's message to the manager resets it", async () => {
  addReport("r1");
  for (let i = 0; i < 6; i++) expect(await run(["r1", "--text", `t${i}`], { env: AGENT })).toBe(0);
  expect(getThread(db, "noc", "r1")!.autoTurns).toBe(6);
  await expect(run(["r1", "--text", "t7"], { env: AGENT })).rejects.toThrow(/automatic turns/);
  expect(calls.length).toBe(6);
  expect(db.query("SELECT 1 FROM inbox WHERE id LIKE 'needs-owner:r1:%'").all().length).toBe(1);
  resetTurns(db, { laptopManagerId: "lm1" }); // what the wake runner does when the owner writes to that manager
  expect(getThread(db, "noc", "r1")!.autoTurns).toBe(0);
  expect(await run(["r1", "--text", "again"], { env: AGENT })).toBe(0);
});

test("an agent's reply records its manager on the thread", async () => {
  addReport("r1");
  await run(["r1", "--text", "hi"], { env: AGENT });
  expect(getThread(db, "noc", "r1")!.laptopManagerId).toBe("lm1");
});

test("an older node without nodes inbound gets a plain managers message", async () => {
  addReport("r1");
  answer = (r) => (r[1] === "inbound" ? { code: 1, stderr: 'error: unknown nodes subcommand "inbound"' } : {});
  expect(await run(["r1", "--text", "hello"])).toBe(0);
  expect(calls.map((c) => c.remote.slice(0, 2).join(" "))).toEqual(["nodes inbound", "managers message"]);
  expect(calls[1]!.remote[2]).toBe("m9");
  expect(arg(calls[1]!.remote, "--text")).toContain('Re: "Which port?"');
});

test("another ssh failure is not retried as an old node", async () => {
  addReport("r1");
  answer = () => ({ code: 1, stderr: "disk full" });
  await expect(run(["r1", "--text", "x"])).rejects.toThrow(/disk full/);
  expect(calls.length).toBe(1);
});

test("an id on two nodes needs --node (exit 2); unknown ids and empty text are refused", async () => {
  addNode("other");
  addReport("r1"); addReport("r1", { node: "other" });
  await expect(run(["r1", "--text", "x"])).rejects.toMatchObject({ exitCode: 2 });
  expect(await run(["r1", "--node", "other", "--text", "x"])).toBe(0);
  expect(calls[0]!.alias).toBe("other-1");
  await expect(run(["zz", "--text", "x"])).rejects.toThrow(/no report/);
  await expect(run(["r1", "--node", "noc", "--text", " "])).rejects.toMatchObject({ exitCode: 2 });
});

test("--wait returns the node's next report on the thread and drops its queued wake", async () => {
  addReport("r1");
  let sleeps = 0;
  const sleep = async (ms: number) => {
    clock += ms;
    if (++sleeps !== 2) return;
    // what the host's ssh stream does when the node pushes its answer
    db.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt,label,thread) VALUES ('a1','noc',2,'ask','Thanks','got it','[]',1,?,'noc · app','r1')", [clock]);
    offer(db, "node:noc", "lm1", { id: "a1", kind: "ask", title: "Thanks" }, clock);
  };
  expect(await run(["r1", "--text", "x", "--wait", "--timeout", "30s", "--json"], { sleep })).toBe(0);
  expect(calls.map((c) => c.remote[1])).toEqual(["inbound"]);
  const last = JSON.parse(out.at(-1)!);
  expect(last).toMatchObject({ answered: true, untrusted: true, answer: { id: "a1", body: "got it", thread: "r1" } });
  expect(db.query<{ pending: string }, []>("SELECT pending FROM wakes WHERE peer='node:noc'").get()!.pending).toBe("[]");
});

test("--wait exits 3 when nothing arrives, and says the message was delivered", async () => {
  addReport("r1");
  expect(await run(["r1", "--text", "x", "--wait", "--timeout", "5s"])).toBe(3);
  expect(err.join("\n")).toMatch(/delivered/);
  expect(db.query("SELECT 1 FROM replies WHERE thread='r1'").get()).not.toBeNull();
  expect(calls.length).toBe(1);
});

test("a caller with no agent env (a terminal, or an agent that cleared it) is counted and refused at 7; nothing resets it", async () => {
  addReport("r1");
  for (let i = 0; i < 6; i++) expect(await run(["r1", "--text", `t${i}`])).toBe(0);
  expect(getThread(db, "noc", "r1")!.autoTurns).toBe(6);
  await expect(run(["r1", "--text", "t7"])).rejects.toThrow("Limit of 6 automatic turns reached on this thread; write to the manager yourself to continue.");
  expect(db.query("SELECT 1 FROM replies WHERE byOwner=1").get()).toBeNull();
  expect(getThread(db, "noc", "r1")!.autoTurns).toBe(6);
});

test("a title or text that starts with a dash travels as --flag=value", async () => {
  addReport("r1", { title: "-x crash" });
  await run(["r1", "--text=--rm -rf is not an option"]);
  const remote = calls[0]!.remote;
  expect(remote).toContain("--title=-x crash");
  expect(remote.some((a) => a.startsWith("--text=") && a.includes("--rm -rf is not an option"))).toBe(true);
});

test("digest stores reports out of the host but still counts their turns", async () => {
  addNode("n2");
  const item = { id: "d1", v: 1, kind: "ask", title: "Q", body: "", refs: [], createdAt: 1, rowid: 1 };
  answer = (r) => (r[1] === "outbox" ? { stdout: JSON.stringify({ protocol: 1, nodeVersion: "3", instanceId: "I", nodeName: "n2", items: [item] }) } : {});
  await runLaptop("pull", ["n2"], deps());
  expect(getThread(db, "n2", "d1")!.autoTurns).toBe(1);
  await runLaptop("pull", ["n2"], deps());
  expect(getThread(db, "n2", "d1")!.autoTurns).toBe(1);
});
