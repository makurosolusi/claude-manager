import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { NODE_SENDS_PER_HOUR } from "../src/nodes/nodes.config.ts";

// Red team through the real CLI: a fake `ssh` runs the remote command locally via `sh -c` (as sshd would) and a
// `claude-manager` shim records the argv it receives. Nothing touches a real host or the real home.
const CLI = resolve(import.meta.dir, "../src/cli.ts");
let root: string, laptop: string, node: string, bin: string, log: string, mark: string;
const prev = process.env.CLAUDE_MANAGER_HOME;

function envFor(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const e: Record<string, string> = { PATH: `${bin}:${process.env.PATH}`, HOME: join(root, "h"), CLAUDE_MANAGER_HOME: home, SHIM_LOG: log, MARK: mark };
  return { ...e, ...extra };
}
const cm = (home: string, args: string[], extra: Record<string, string> = {}) =>
  Bun.spawn([process.execPath, CLI, ...args], { env: envFor(home, extra), stdout: "pipe", stderr: "pipe", stdin: "ignore", cwd: root });
async function res(p: ReturnType<typeof cm>) {
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { stdout, stderr, code };
}
const run = async (home: string, args: string[], extra: Record<string, string> = {}) => res(cm(home, args, extra));
const shimCalls = () => readdirSync(log).map((f) => readFileSync(join(log, f), "utf8").split("\0").slice(0, -1));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nodes-rtcli-"));
  [laptop, node, bin, log, mark] = ["laptop", "node", "bin", "log", "mark"].map((d) => join(root, d)) as [string, string, string, string, string];
  for (const d of [laptop, node, bin, log, join(root, "h")]) mkdirSync(d, { recursive: true });
  mark = join(root, "MARKER");
  // fake ssh: drop ssh options, take <alias> <cmd>, run cmd under sh -c like sshd
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nwhile [ "$1" = "-o" ]; do shift 2; done\nshift\nexec sh -c "$1"\n`);
  // shim for the remote claude-manager: record argv, answer a status-like JSON
  writeFileSync(join(bin, "claude-manager"), `#!/bin/sh\nf="$SHIM_LOG/$$.$(date +%s%N 2>/dev/null)$RANDOM"\nfor a in "$@"; do printf '%s\\0' "$a" >> "$f"; done\nprintf '{"ok":true,"protocol":1,"nodeVersion":"1","claudeSignedIn":true}\\n'\n`);
  chmodSync(join(bin, "ssh"), 0o755); chmodSync(join(bin, "claude-manager"), 0o755);
  process.env.CLAUDE_MANAGER_HOME = laptop;
});
afterEach(() => {
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(root, { recursive: true, force: true });
});
const laptopDb = () => openNodesDb();
const addNodeRow = () => { const d = laptopDb(); d.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('noc','noc-1',1)"); d.close(); };

test("nodes add refuses hostile aliases and names: nothing is spawned, nothing is stored", async () => {
  const bad = ["-oProxyCommand=touch MARKER", "x;touch MARKER", "a\nb", "ｎoc-1", "a b", "$(touch MARKER)", "`touch MARKER`", "a'b", "-v"];
  for (const alias of bad) {
    const r = await run(laptop, ["nodes", "add", "noc", "--ssh", alias]);
    expect(r.code).not.toBe(0);
  }
  for (const name of ["x;id", "a\nb", "-x", "../x", "ｎoc"]) expect((await run(laptop, ["nodes", "add", name, "--ssh", "noc-1"])).code).not.toBe(0);
  expect(shimCalls()).toEqual([]);
  expect(existsSync(mark)).toBe(false);
  const d = laptopDb(); expect(d.query("SELECT 1 FROM nodes").all()).toEqual([]); d.close();
});

test("nodes send delivers hostile text as one argv element; the node never executes it", async () => {
  addNodeRow();
  const text = `'; touch ${mark}; $(touch ${mark}) \`touch ${mark}\` "q" \\ \n--wait\n`;
  const r = await run(laptop, ["nodes", "send", "noc", "mgr-1", "--text", text, "--json"]);
  expect(r.code).toBe(0);
  expect(existsSync(mark)).toBe(false);
  const [argv] = shimCalls();
  expect(argv!.slice(0, 4)).toEqual(["managers", "message", "mgr-1", "--text"]);
  expect(argv![4]).toContain(text);
  expect(argv).toHaveLength(6); // managers message id --text <text> --json: the \n--wait in the text did not become a flag
});

test("nodes send cannot exceed the hourly cap through parallel calls", async () => {
  addNodeRow();
  const procs = Array.from({ length: NODE_SENDS_PER_HOUR + 4 }, () => res(cm(laptop, ["nodes", "send", "noc", "mgr-1", "--text", "hi"])));
  const results = await Promise.all(procs);
  expect(shimCalls().length).toBeLessThanOrEqual(NODE_SENDS_PER_HOUR);
  expect(results.filter((r) => r.code === 0).length).toBeLessThanOrEqual(NODE_SENDS_PER_HOUR);
  // a call that loses the race to SQLITE_BUSY should say "cap", not crash with a database error
  expect(results.filter((r) => r.code !== 0 && /database is locked|SQLITE/i.test(r.stderr))).toEqual([]);
}, 60_000); // NODE_SENDS_PER_HOUR + 8 real CLI spawns

test("agent callers cannot run owner-only verbs or change nodes settings", async () => {
  addNodeRow();
  const agent = { CLAUDECODE: "1" };
  for (const args of [["nodes", "add", "x", "--ssh", "x1"], ["nodes", "rm", "noc"], ["nodes", "ack", "--all"], ["nodes", "join", "--name", "n", "--principal", "p", "--principal-name", "pn"], ["nodes", "leave", "--principal", "p"],
    ["config", "set", "nodes.escalateAfterMin", "5"]]) {
    const r = await run(args[0] === "nodes" && ["join", "leave"].includes(args[1]!) ? node : laptop, args, agent);
    expect({ args, code: r.code }).toEqual({ args, code: 1 });
  }
  expect(existsSync(join(node, "nodes", "role.json"))).toBe(false);
  expect(shimCalls()).toEqual([]);
});

test("a node-side process cannot forge a principal's ack to hide undelivered reports", async () => {
  await run(node, ["nodes", "join", "--name", "n1", "--principal", "real", "--principal-name", "lap"]);
  await run(node, ["nodes", "report", "--kind", "blocker", "--title", "needs a human"]);
  await run(node, ["nodes", "outbox", "--json", "--principal", "forged", "--since", "999999999"]);
  const d = new Database(join(node, "nodes", "nodes.db"), { readonly: true });
  const forged = d.query("SELECT 1 FROM followers WHERE principalId='forged'").all();
  d.close();
  expect(forged).toEqual([]);
});

test("two nodes report processes at once lose and duplicate nothing", async () => {
  await run(node, ["nodes", "join", "--name", "n1", "--principal", "real", "--principal-name", "lap"]);
  const mk = (tag: string) => Array.from({ length: 12 }, (_, i) => res(cm(node, ["nodes", "report", "--kind", "progress", "--title", `${tag}${i}`, "--milestone"])));
  const rs = await Promise.all([...mk("A"), ...mk("B")]);
  expect(rs.filter((r) => r.code !== 0).map((r) => r.stderr)).toEqual([]);
  const d = new Database(join(node, "nodes", "nodes.db"), { readonly: true });
  const rows = d.query<{ rowid: number; title: string }, []>("SELECT rowid, title FROM outbox ORDER BY rowid").all();
  d.close();
  expect(rows).toHaveLength(24);
  expect(new Set(rows.map((r) => r.title)).size).toBe(24);
});

test("kill -9 during appends leaves a consistent outbox: no torn rows, rowids gap-free, the next report works", async () => {
  await run(node, ["nodes", "join", "--name", "n1", "--principal", "real", "--principal-name", "lap"]);
  const script = join(root, "spam.ts");
  writeFileSync(script, `import { openNodesDb } from ${JSON.stringify(resolve(import.meta.dir, "../src/nodes/nodes.db.ts"))};
import { appendReport } from ${JSON.stringify(resolve(import.meta.dir, "../src/nodes/nodes.outbox.ts"))};
const db = openNodesDb(); console.log("ready");
for (let i = 0; ; i++) appendReport(db, { kind: "progress", title: "t" + i, milestone: true, body: "x".repeat(2000) });`);
  const p = Bun.spawn([process.execPath, script], { env: envFor(node), stdout: "pipe", stderr: "ignore" });
  const reader = p.stdout.getReader();
  await reader.read(); // "ready": the child is appending now
  p.kill(9);
  await p.exited;
  const d = new Database(join(node, "nodes", "nodes.db"));
  expect(d.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()!.integrity_check).toBe("ok");
  const ids = d.query<{ rowid: number }, []>("SELECT rowid FROM outbox ORDER BY rowid").all().map((r) => r.rowid);
  d.close();
  ids.forEach((id, i) => expect(id).toBe(ids[0]! + i));
  expect((await run(node, ["nodes", "report", "--kind", "done", "--title", "after crash"])).code).toBe(0);
});

test("report masks secrets in title, body and refs before storing", async () => {
  await run(node, ["nodes", "join", "--name", "n1", "--principal", "real", "--principal-name", "lap"]);
  const key = "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKl";
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA7hunter2hunter2hunter2\n-----END RSA PRIVATE KEY-----";
  const r = await run(node, ["nodes", "report", "--kind", "blocker", "--title", `token ${key}`, "--body", `password=Tr0ub4dor&3xyz\n${pem}\nANTHROPIC_API_KEY=${key}`, "--ref", `https://u:hunter2hunter2@host/x?token=${key}`]);
  expect(r.code).toBe(0);
  const d = new Database(join(node, "nodes", "nodes.db"), { readonly: true });
  const all = JSON.stringify(d.query("SELECT * FROM outbox").all());
  d.close();
  for (const s of [key, "Tr0ub4dor", "MIIEowIBAAKCAQEA", "hunter2hunter2"]) expect(all).not.toContain(s);
});
