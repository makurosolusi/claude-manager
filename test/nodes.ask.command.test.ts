import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAsk, runInbound } from "../src/nodes/nodes.ask.command.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { identityHeader } from "../src/control/peer.identity.ts";
import { writeRole } from "./nodes.test.fixture.ts";

let home: string, db: Database, clock: number, out: string[], err: string[];
const prev = process.env.CLAUDE_MANAGER_HOME;
const deps = (env: NodeJS.ProcessEnv = {}) => ({ db, env, tty: false, now: () => clock, sleep: async (ms: number) => { clock += ms; }, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
const HEADER = identityHeader({ label: "air-malik · claude-manager", machine: "air-malik", project: "claude-manager" });
/** What the laptop's ssh call looks like on the node: the CLAUDECODE guard, an ssh session and no terminal. */
const SSH_ENV = { CLAUDECODE: "1", SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 22" };
const inbound = (over: Record<string, string> = {}, env: NodeJS.ProcessEnv = SSH_ENV) => {
  const o = { thread: "T1", "reply-id": "R1", title: "Which port?", text: `${HEADER} Re: "Which port?" [thread T1]\nuse 8080`, manager: "m1", ...over };
  return runInbound([...Object.entries(o).flatMap(([k, v]) => [`--${k}`, v]), "--json"], deps(env));
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nodes-ask-"));
  process.env.CLAUDE_MANAGER_HOME = home;
  writeRole("noc");
  db = openNodesDb();
  clock = 10_000; out = []; err = [];
});
afterEach(() => {
  db.close();
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

test("inbound stores the reply with its sender, strips what is unsafe and offers it to the wake gate", async () => {
  expect(await inbound({ text: `${HEADER} Re: "Which port?" [thread T1]\n\x1b[31muse 8080\x1b[0m key=sk-ant-abcdefghijklmnopqrstuvwxyz0123` })).toBe(0);
  const row = db.query<{ fromLabel: string; machine: string; managerId: string; text: string; readAt: number | null }, []>("SELECT * FROM inbound WHERE id='R1'").get()!;
  expect(row).toMatchObject({ fromLabel: "air-malik · claude-manager", machine: "air-malik", managerId: "m1", readAt: null });
  expect(row.text).toContain("use 8080");
  expect(row.text).not.toContain("\x1b");
  expect(row.text).not.toContain("sk-ant-abcdefghij");
  const wake = db.query<{ pending: string }, []>("SELECT pending FROM wakes WHERE peer='laptop' AND target='m1'").get()!;
  expect(JSON.parse(wake.pending)[0]).toMatchObject({ id: "R1", thread: "T1", machine: "air-malik" });
});

test("a retried inbound with the same reply id is stored once", async () => {
  await inbound();
  await inbound();
  expect(JSON.parse(out.at(-1)!)).toEqual({ stored: false, id: "R1" });
  expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM inbound").get()!.n).toBe(1);
});

test("inbound refuses a local manager session and bad arguments", async () => {
  await expect(inbound({}, { ...SSH_ENV, CLAUDE_CODE_SESSION_ID: "m7" })).rejects.toThrow(/cannot/);
  await expect(inbound({}, {})).rejects.toThrow(/cannot/); // env cleared: no ssh session, so not the laptop's call
  await expect(inbound({}, { CLAUDECODE: "1" })).rejects.toThrow(/cannot/);
  expect(db.query("SELECT 1 FROM inbound").get()).toBeNull();
  await expect(inbound({ thread: "bad thread" })).rejects.toMatchObject({ exitCode: 2 });
  await expect(inbound({ manager: "a b" })).rejects.toMatchObject({ exitCode: 2 });
});

test("ask files an ask report that opens a thread, and continues --thread", async () => {
  expect(await runAsk(["--title", "Which port?", "--body", "for the api", "--json"], deps())).toBe(0);
  const first = JSON.parse(out[0]!);
  expect(first.thread).toBe(first.id);
  await runAsk(["--title", "Again", "--thread", first.id, "--json"], deps());
  const second = db.query<{ kind: string; thread: string }, []>("SELECT kind, thread FROM outbox ORDER BY rowid DESC").get()!;
  expect(second).toEqual({ kind: "ask", thread: first.id });
  await expect(runAsk([], deps())).rejects.toMatchObject({ exitCode: 2 });
});

test("ask --wait returns the laptop's reply, marks it read and drops its queued wake", async () => {
  const sleeping = deps();
  let rounds = 0;
  sleeping.sleep = async (ms) => {
    clock += ms;
    if (++rounds === 2) {
      const t = db.query<{ id: string }, []>("SELECT id FROM outbox").get()!.id;
      await inbound({ thread: t, "reply-id": "R9", manager: "m1" });
    }
  };
  expect(await runAsk(["--title", "Q", "--wait", "--timeout", "30s", "--json"], sleeping)).toBe(0);
  const res = JSON.parse(out.at(-1)!);
  expect(res).toMatchObject({ answered: true, untrusted: true, reply: { id: "R9", machine: "air-malik" } });
  expect(res.reply.text).toContain("use 8080");
  expect(db.query<{ readAt: number | null }, []>("SELECT readAt FROM inbound WHERE id='R9'").get()!.readAt).not.toBeNull();
  expect(db.query<{ pending: string }, []>("SELECT pending FROM wakes WHERE peer='laptop'").get()!.pending).toBe("[]");
});

test("ask --wait exits 3 when the laptop does not answer", async () => {
  expect(await runAsk(["--title", "Q", "--wait", "--timeout", "5s"], deps())).toBe(3);
  expect(err.join("\n")).toMatch(/no answer/);
});
