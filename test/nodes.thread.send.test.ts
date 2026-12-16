import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { runLaptop, type LaptopDeps } from "../src/nodes/nodes.laptop.ts";
import type { RunSsh, SshResult } from "../src/nodes/nodes.ssh.ts";

let home: string, db: Database, result: Partial<SshResult>;
const prev = process.env.CLAUDE_MANAGER_HOME;
const ssh: RunSsh = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, authFailed: false, ...result });
const run = (args: string[], over: LaptopDeps = {}) => runLaptop("send", args, { db, runSsh: ssh, env: {}, now: () => 5000, hostname: () => "laptop", out: () => {}, err: () => {}, platform: "linux", ...over });
const stored = () => db.query<{ id: string; node: string; thread: string; text: string; machine: string; at: number }, []>("SELECT * FROM replies").all();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nodes-send-"));
  process.env.CLAUDE_MANAGER_HOME = home;
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('noc','noc-1',1)");
  result = {};
});
afterEach(() => {
  db.close();
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

test("a delivered send is recorded for the conversation view, without the identity header", async () => {
  expect(await run(["noc", "m-1", "--text", "please run the build"])).toBe(0);
  const rows = stored();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ node: "noc", thread: "send-m-1", text: "please run the build", at: 5000 });
  expect(rows[0]!.text).not.toContain("From manager");
});

test("a send the node refused is not recorded", async () => {
  result = { code: 1, stderr: "boom" };
  await expect(run(["noc", "m-1", "--text", "x"])).rejects.toThrow();
  expect(stored()).toHaveLength(0);
});

test("each delivered send is one row with its own id", async () => {
  await run(["noc", "m-1", "--text", "one"]);
  await run(["noc", "m-1", "--text", "two"]);
  const rows = stored();
  expect(rows.map((r) => r.text)).toEqual(["one", "two"]);
  expect(new Set(rows.map((r) => r.id)).size).toBe(2);
});
