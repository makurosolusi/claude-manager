import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createServer } from "node:net";
import { runForward, type ForwardHooks } from "../src/commands/remotes.forward.ts";
import { runRemotes, type RemotesDeps } from "../src/commands/remotes.command.ts";
import { CliError } from "../src/cli.error.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { ForwardView } from "../src/nodes/nodes.view.types.ts";
import { forwardRows } from "../src/nodes/remotes.forwards.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database, out: string[], err: string[], afterChanges: number, live: ForwardView[] | null;
const AGENT = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "sess-1" };
const ctx = () => ({ db, ssh: async () => { throw new Error("no ssh expected"); }, now: () => 1, host: "laptop", out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
const hooks = (over: Partial<ForwardHooks> = {}): ForwardHooks => ({
  ownerOnly: () => {}, usage: (p) => new CliError(`usage: ${p}`, 2), afterChange: async () => { afterChanges++; },
  portFree: async () => true, live: async () => live, ...over, // test-only: no real port binding
});
const deps = (over: RemotesDeps = {}): RemotesDeps => ({ db, env: {}, platform: "linux", out: (l) => out.push(l), err: (l) => err.push(l), kick: async () => true, state: async () => [], ...over });
const view = (over: Partial<ForwardView> = {}): ForwardView => ({ node: "r1", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 3000, label: null, state: "connected", reason: null, nextRetryAt: null, listening: true, blocked: null, suggested: null, ...over });

beforeEach(() => {
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('r1','r1-ssh',1)");
  out = []; err = []; afterChanges = 0; live = null;
});
afterEach(() => db.close());

test("forward add stores <local>:<remote> with the default host, label and the host kick", async () => {
  expect(await runForward(ctx(), ["add", "r1", "3000:3001", "--label", "web app"], hooks())).toBe(0);
  expect(forwardRows(db, "r1")).toMatchObject([{ localPort: 3000, remotePort: 3001, remoteHost: "127.0.0.1", label: "web app" }]);
  expect(out).toEqual(["forward added: 127.0.0.1:3000 -> r1-ssh 127.0.0.1:3001 (web app)"]);
  expect(afterChanges).toBe(1);
});

test("forward add --host takes a name, IPv4 or bracketed IPv6 and refuses option-like values", async () => {
  await runForward(ctx(), ["add", "r1", "3000:80", "--host", "db.internal"], hooks());
  await runForward(ctx(), ["add", "r1", "3001:80", "--host", "[::1]"], hooks());
  expect(forwardRows(db).map((r) => r.remoteHost)).toEqual(["db.internal", "[::1]"]);
  await expect(runForward(ctx(), ["add", "r1", "3002:80", "--host=-oProxyCommand=x"], hooks())).rejects.toThrow(/invalid remote host/);
  expect(forwardRows(db)).toHaveLength(2);
});

test("forward add refuses a bad spec, a missing remote and extra arguments", async () => {
  for (const args of [["add", "r1", "3000"], ["add", "r1", "x:y"], ["add", "r1"], ["add", "r1", "1:1", "extra"]]) await expect(runForward(ctx(), args, hooks())).rejects.toThrow();
  await expect(runForward(ctx(), ["add", "ghost", "3000:3000"], hooks())).rejects.toThrow(/unknown node/);
  expect(forwardRows(db)).toEqual([]);
  expect(afterChanges).toBe(0);
});

test("forward add on a busy laptop port says so and stores nothing", async () => {
  await expect(runForward(ctx(), ["add", "r1", "3000:3000"], hooks({ portFree: async (p) => p !== 3000 }))).rejects.toThrow(/laptop port 3000 is in use by another program; 3001 is free/);
  expect(forwardRows(db)).toEqual([]);
});

test("forward list shows state from the host, or the saved rows when it is stopped; --json is machine-readable", async () => {
  await runForward(ctx(), ["add", "r1", "3000:3000"], hooks());
  out = [];
  live = [view({ listening: false, reason: "nothing is listening on 127.0.0.1:3000 there" })];
  await runForward(ctx(), ["list", "r1"], hooks());
  expect(out[0]).toContain("3000 -> 127.0.0.1:3000");
  expect(out[0]).toContain("connected");
  expect(out[0]).toContain("nothing listening there");
  out = []; live = null;
  await runForward(ctx(), ["list", "r1", "--json"], hooks());
  expect(JSON.parse(out[0]!)).toEqual({ hostRunning: false, forwards: [{ localPort: 3000, remoteHost: "127.0.0.1", remotePort: 3000, label: null, paused: false, state: null, reason: null, listening: null, stats: null }] });
  out = [];
  await runForward(ctx(), ["list", "r1"], hooks());
  expect(out[0]).toContain("host stopped");
  out = [];
  await runForward(ctx(), ["list", "other"], hooks());
  expect(out[0]).toContain("No forwards on other");
});

test("forward edit changes the named fields, --label \"\" clears the label, and the host is kicked", async () => {
  await runForward(ctx(), ["add", "r1", "3000:3000", "--label", "web"], hooks());
  out = []; afterChanges = 0;
  expect(await runForward(ctx(), ["edit", "r1", "3000", "--remote", "4000", "--host", "db.internal", "--label", ""], hooks())).toBe(0);
  expect(forwardRows(db, "r1")).toMatchObject([{ localPort: 3000, remotePort: 4000, remoteHost: "db.internal", label: null }]);
  expect(out).toEqual(["forward changed: 127.0.0.1:3000 -> r1-ssh db.internal:4000"]);
  expect(afterChanges).toBe(1);
  await runForward(ctx(), ["edit", "r1", "3000", "--local", "3100"], hooks());
  expect(forwardRows(db, "r1").map((f) => f.localPort)).toEqual([3100]);
});

test("forward edit refuses a bad port, nothing to change and an unknown forward", async () => {
  await runForward(ctx(), ["add", "r1", "3000:3000"], hooks());
  afterChanges = 0;
  await expect(runForward(ctx(), ["edit", "r1", "3000", "--remote", "x"], hooks())).rejects.toThrow(/invalid port/);
  await expect(runForward(ctx(), ["edit", "r1", "3000"], hooks())).rejects.toThrow(/nothing to change/);
  await expect(runForward(ctx(), ["edit", "r1", "3999", "--label", "a"], hooks())).rejects.toThrow(/no forward on laptop port 3999/);
  await expect(runForward(ctx(), ["edit", "r1"], hooks())).rejects.toThrow(/forward edit expects/);
  expect(afterChanges).toBe(0);
});

test("forward pause and resume flip the stored flag; list shows paused and the traffic of a running forward", async () => {
  await runForward(ctx(), ["add", "r1", "3000:3000"], hooks());
  out = []; afterChanges = 0;
  expect(await runForward(ctx(), ["pause", "r1", "3000"], hooks())).toBe(0);
  expect(forwardRows(db, "r1")[0]!.paused).toBe(true);
  expect(out).toEqual(["forward 3000 of r1 paused"]);
  await runForward(ctx(), ["list", "r1"], hooks());
  expect(out[1]).toContain("paused");
  await runForward(ctx(), ["resume", "r1", "3000"], hooks());
  expect(forwardRows(db, "r1")[0]!.paused).toBe(false);
  expect(afterChanges).toBe(2);
  const stats = { since: 1, connections: 4, active: 1, lastAccessAt: 2, bytesIn: 10, bytesOut: 20, errors: 1, refused: 1, lastError: null, clients: [] };
  live = [view({ stats })];
  out = [];
  await runForward(ctx(), ["list", "r1"], hooks());
  expect(out[0]).toContain("4 conns, 1 open, in 10 B, out 20 B, 2 errors");
  out = [];
  await runForward(ctx(), ["list", "r1", "--json"], hooks());
  expect(JSON.parse(out[0]!).forwards[0]).toMatchObject({ paused: false, stats });
  await expect(runForward(ctx(), ["pause", "r1", "x"], hooks())).rejects.toThrow(/forward pause expects/);
});

test("edit, pause and resume are owner-only", async () => {
  const deny = hooks({ ownerOnly: () => { throw new CliError("owner only", 1); } });
  for (const args of [["edit", "r1", "3000", "--label", "a"], ["pause", "r1", "3000"], ["resume", "r1", "3000"]]) await expect(runForward(ctx(), args, deny)).rejects.toThrow(/owner only/);
});

test("forward rm removes by laptop port; an unknown one is an error", async () => {
  await runForward(ctx(), ["add", "r1", "3000:3000"], hooks());
  expect(await runForward(ctx(), ["rm", "r1", "3000"], hooks())).toBe(0);
  expect(forwardRows(db)).toEqual([]);
  expect(afterChanges).toBe(2);
  await expect(runForward(ctx(), ["rm", "r1", "3000"], hooks())).rejects.toThrow(/no forward on laptop port 3000/);
  await expect(runForward(ctx(), ["rm", "r1", "abc"], hooks())).rejects.toThrow(/expects <remote> <local-port>/);
});

test("add and rm are owner-only through `remotes`; list is not; the usage names forward", async () => {
  await expect(runRemotes(["forward", "add", "r1", "3000:3000"], deps({ env: AGENT }))).rejects.toThrow(/owner-only/);
  await expect(runRemotes(["forward", "rm", "r1", "3000"], deps({ env: AGENT }))).rejects.toThrow(/owner-only/);
  expect(forwardRows(db)).toEqual([]);
  await runRemotes(["forward", "list", "r1"], deps({ env: AGENT }));
  expect(out[0]).toContain("No forwards");
  out = [];
  await runRemotes(["help"], deps());
  expect(out.join("\n")).toContain("remotes forward add <remote> <local>:<remote-port>");
  await expect(runRemotes(["forward", "bogus"], deps())).rejects.toThrow(/forward expects add\|list\|edit\|pause\|resume\|rm/);
});

test("through `remotes` an owner adds a forward on a free local port and the host is kicked", async () => {
  const srv = createServer().listen(0, "127.0.0.1");
  await new Promise<void>((r) => srv.once("listening", r));
  const port = (srv.address() as { port: number }).port;
  srv.close();
  await Bun.sleep(10);
  let kicked = 0;
  expect(await runRemotes(["forward", "add", "r1", `${port}:80`], deps({ kick: async () => { kicked++; return true; } }))).toBe(0);
  expect(forwardRows(db).map((r) => r.localPort)).toEqual([port]);
  expect(kicked).toBe(1);
});
