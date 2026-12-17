import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { HostCallError } from "../src/host/host.client.ts";
import { ShellHistory } from "../src/host/shells.expect.ts";
import { shellHandlers } from "../src/host/shells.host.ts";
import { ShellTracker } from "../src/host/workers.shells.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { makeShellsModule, type ShellsHostCaller } from "../src/server/shells.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5760; // test-only: the request is never sent
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const db = undefined as never;

const mod = (reply: (req: { verb: string; args: unknown }) => unknown) => {
  const sent: { verb: string; args: unknown }[] = [];
  const call: ShellsHostCaller = async (req) => {
    sent.push(req);
    const out = reply(req);
    if (out instanceof Error) throw out;
    return out;
  };
  return { sent, m: makeShellsModule(call) };
};
const get = (m: ReturnType<typeof mod>["m"], path: string, h: Record<string, string> = { "x-cm-token": TOKEN }) =>
  Promise.resolve(m.read(db, new URL(`${BASE}${path}`), new Request(`${BASE}${path}`, { headers: h }), RW)!);
const post = (m: ReturnType<typeof mod>["m"], path: string, h: Record<string, string> = {}) =>
  m.write(new Request(`${BASE}${path}`, { method: "POST", body: "{}", headers: { "content-type": "application/json", origin: BASE, "x-cm-token": TOKEN, ...h } }), db, path, RW, PORT);

describe("shells API", () => {
  test("list and tail are reads that send their verb; stop is the only write", async () => {
    const { sent, m } = mod((r) => (r.verb === "shells.list" ? [{ taskId: "sh1" }] : { text: "hi", size: 2 }));
    expect(m.matches(`/api/managers/${MID}/shells`)).toBe(true);
    expect(m.matches(`/api/managers/${MID}/shells/sh1/tail`)).toBe(true);
    expect(m.matches(`/api/managers/${MID}/board`)).toBe(false);
    expect(m.isWrite("GET", `/api/managers/${MID}/shells/sh1/stop`)).toBe(false);
    expect(m.isWrite("POST", `/api/managers/${MID}/shells/sh1/stop`)).toBe(true);
    expect(m.isWrite("POST", `/api/managers/${MID}/shells/sh1/tail`)).toBe(false);
    expect(await (await get(m, `/api/managers/${MID}/shells`)).json()).toEqual([{ taskId: "sh1" }]);
    expect(await (await get(m, `/api/managers/${MID}/shells/sh1/tail`)).json()).toEqual({ text: "hi", size: 2 });
    expect(sent).toEqual([{ verb: "shells.list", args: { managerId: MID } }, { verb: "shells.tail", args: { managerId: MID, taskId: "sh1" } }]);
  });

  test("403 without the token, 400 for unsafe ids, host status passes through", async () => {
    const { sent, m } = mod(() => new HostCallError("no manager x", 404));
    expect((await get(m, `/api/managers/${MID}/shells`, {})).status).toBe(403);
    expect((await get(m, "/api/managers/..%2Fx/shells")).status).toBe(400);
    expect((await get(m, `/api/managers/${MID}/shells/a%20b/tail`)).status).toBe(400);
    expect(sent).toEqual([]);
    expect((await get(m, `/api/managers/${MID}/shells`)).status).toBe(404);
  });

  test("privacy mode masks paths in the list and the tail", async () => {
    const home = process.env.HOME!;
    const { m } = mod(() => ({ cmd: `cat ${home}/secret/f.txt`, text: `${home}/secret/f.txt` }));
    setPrivacy(true);
    try {
      expect(JSON.stringify(await (await get(m, `/api/managers/${MID}/shells`)).json())).not.toContain(`${home}/secret`);
      expect(JSON.stringify(await (await get(m, `/api/managers/${MID}/shells/sh1/tail`)).json())).not.toContain(`${home}/secret`);
    } finally {
      setPrivacy(false);
    }
  });

  test("stop is owner-only: no token, wrong origin and read-only are refused before the host is called", async () => {
    const { sent, m } = mod(() => ({ taskId: "sh1", stopped: true }));
    const path = `/api/managers/${MID}/shells/sh1/stop`;
    expect((await post(m, path, { "x-cm-token": "bad" })).status).toBe(403);
    expect((await post(m, path, { origin: "http://evil.example" })).status).toBe(403);
    expect(sent).toEqual([]);
    const ok = await post(m, path);
    expect(ok.status).toBe(200);
    expect(sent[0]).toMatchObject({ verb: "shells.stop", args: { managerId: MID, taskId: "sh1" } });
    expect((sent[0]!.args as { by: string }).by).toStartWith("owner:");
  });

  test("an agent's write to the stop path asks the owner", () => {
    const cmd = `curl -X POST ${BASE}/api/managers/${MID}/shells/sh1/stop`;
    const snap = parseSnapshot(JSON.stringify({ version: 3, compiledBy: "t", configSha: "t", protect: "ask", matrix: { main: {} }, testCommands: ["bun test"], delegate: { caps: [], maxTtlMin: 60 } }));
    const call = (command: string) => decide({ tool_name: "Bash", tool_input: { command }, session_id: "s", cwd: process.env.HOME } as never, snap, nodePolicyFs).decision;
    expect(call(cmd)).toBe("ask");
    expect(call(`curl -s ${BASE}/api/managers/${MID}/shells`)).not.toBe("ask"); // reading stays free
  });
});

describe("shell host verbs", () => {
  const setup = (mode = "chat", db: Database | null = null) => {
    const dir = mkdtempSync(join(tmpdir(), "shells-host-"));
    const tasks = join(dir, "claude-501", "proj", "sess", "tasks"); // test-only: the CLI's folder shape
    mkdirSync(tasks, { recursive: true });
    const out = join(tasks, "sh1.output");
    writeFileSync(out, "[progress] 1/2\nhello\n");
    const t = new ShellTracker(() => new ShellHistory(null));
    t.noteCall({ id: "b1", name: "Bash", input: { command: "bun test", run_in_background: true } });
    t.noteResult({ toolUseId: "b1", preview: `Command running in background with ID: sh1. Output is being written to: ${out}.` });
    t.onTask({ type: "task", phase: "started", taskId: "sh1", toolUseId: "b1" } as never, Date.now());
    const stopped: string[] = [];
    const logs: string[] = [];
    const reg = {
      list: () => [{ id: MID, mode }],
      shellInfos: (id: string) => t.info(Date.now(), 60_000, { managerId: id, cwd: "/w" }),
      shellsOf: () => t,
      workerControl: () => ({ stopTask: async (id: string) => void stopped.push(id) }),
    };
    return { h: shellHandlers({ reg, db, log: (l) => logs.push(l) }), stopped, logs, dir };
  };
  const ctx = {} as never;

  test("list gives the detail with progress, tail the output, both 404 for unknown ids", async () => {
    const { h, dir } = setup();
    try {
      const list = (await h["shells.list"]!({ managerId: MID }, ctx)) as { taskId: string; progress?: unknown }[];
      expect(list[0]).toMatchObject({ taskId: "sh1", progress: { done: 1, total: 2 } });
      expect(await h["shells.tail"]!({ managerId: MID, taskId: "sh1" }, ctx)).toMatchObject({ text: "[progress] 1/2\nhello\n" });
      await expect(Promise.resolve().then(() => h["shells.tail"]!({ managerId: MID, taskId: "zz" }, ctx))).rejects.toBeInstanceOf(CliError);
      await expect(Promise.resolve().then(() => h["shells.list"]!({ managerId: "nope" }, ctx))).rejects.toBeInstanceOf(CliError);
    } finally {
      removeTempDir(dir);
    }
  });

  test("stop asks the CLI to stop that one task (never the session) and logs who; unknown shells and terminal sessions are refused", async () => {
    const { h, stopped, logs, dir } = setup();
    try {
      expect(await h["shells.stop"]!({ managerId: MID, taskId: "sh1", by: "owner:loopback" }, ctx)).toEqual({ taskId: "sh1", stopped: true });
      expect(stopped).toEqual(["sh1"]);
      expect(logs[0]).toContain("owner:loopback");
      await expect(Promise.resolve().then(() => h["shells.stop"]!({ managerId: MID, taskId: "other" }, ctx))).rejects.toBeInstanceOf(CliError);
      expect(stopped).toEqual(["sh1"]);
      const term = setup("terminal");
      await expect(Promise.resolve().then(() => term.h["shells.stop"]!({ managerId: MID, taskId: "sh1" }, ctx))).rejects.toMatchObject({ reason: "conflict" });
      expect(term.stopped).toEqual([]);
      removeTempDir(term.dir);
    } finally {
      removeTempDir(dir);
    }
  });

  test("the task link is set only when exactly one task has a worker running, never a stale in-progress one", async () => {
    const db = openTasksDb(join(mkdtempSync(join(tmpdir(), "shells-tasks-")), "tasks", "tasks.db"));
    const { h, dir } = setup("chat", db);
    try {
      const add = (title: string, status: "in_progress" | "todo") => upsertTask(db, { project: "p", cwd: "/w", title, source: "manager", managerId: MID, status }, "t", Date.now());
      const run = (taskId: number, runKey: string) => upsertRun(db, { managerId: MID, runKey, taskId, agentId: null, name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: Date.now() });
      const link = async () => ((await h["shells.list"]!({ managerId: MID }, ctx)) as { task?: { ref: string; title: string } }[])[0]!.task;
      expect(await link()).toBeUndefined(); // none
      add("Old task, its worker ended", "in_progress");
      expect(await link()).toBeUndefined(); // in progress but no worker runs on it
      const one = add("Fix the thing", "in_progress").task;
      add("Later", "todo");
      run(one.id, "w1");
      expect(await link()).toEqual({ ref: `T-${one.id}`, title: "Fix the thing" }); // the stale one is skipped
      const second = add("Second", "in_progress").task;
      run(second.id, "w2");
      expect(await link()).toBeUndefined(); // two live: a guess, so no claim
    } finally {
      db.close();
      removeTempDir(dir);
    }
  });
});
