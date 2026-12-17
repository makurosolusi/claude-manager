import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderBrain } from "../src/brain/brain.render.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { sleepCommand } from "../src/commands/sleep.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { SLEEP_DONE_MARKER, stopDecision, type StopInput } from "../src/policy/policy.sleep.ts";
import { hookEnv, makeSnapshot } from "./hook.fixture.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

const HOUR = 3_600_000;
const SINCE = "2026-11-28T01:00:00.000Z";
const task = (n: number) => ({ id: `b${n}`, text: `Task number ${n} to finish`, src: "owner" as const, at: SINCE });
const report = (queued: string) => `## Decisions\nx\n## Queued for the owner\n${queued}\n## Not done and why\ny\n${SLEEP_DONE_MARKER}`;

describe("stopDecision: the marker with open tasks", () => {
  const base: StopInput = {
    asleep: true, sessionOk: true, until: new Date(Date.now() + HOUR).toISOString(), maxContinues: 3, count: 0, lastHash: null,
    message: `done\n${SLEEP_DONE_MARKER}`, stopHookActive: false, permissionMode: "default", openTasks: [1, 2, 3, 4, 5, 6, 7].map(task),
  };
  test("is sent back once with up to 5 titles", () => {
    const r = stopDecision(base);
    if (r.decision !== "block") throw new Error("expected block");
    expect(r.nextCount).toBe(1);
    expect(r.reason).toContain("Your report says done, but these tasks are still open: Task number 1 to finish; Task number 2 to finish;");
    expect(r.reason).toContain('TaskUpdate it with owner "owner"');
    expect(r.reason).toContain("Task number 5 to finish");
    expect(r.reason).not.toContain("Task number 6");
    // same open set again (no progress): the stop is accepted
    expect(stopDecision({ ...base, count: 1, lastHash: r.hash })).toEqual({ decision: "allow", rule: "sleep:done-open" });
    // progress (a different open set) is sent back again
    expect(stopDecision({ ...base, count: 1, lastHash: r.hash, openTasks: base.openTasks!.slice(1) }).decision).toBe("block");
  });
  test("accepted when 'Queued for the owner' names the tasks (by id or title), or with no tasks", () => {
    expect(stopDecision({ ...base, openTasks: [task(1), task(2)], message: report("- b1: needs a key\n- task number 2 to finish: needs push") })).toEqual({ decision: "allow", rule: "sleep:done" });
    expect(stopDecision({ ...base, openTasks: [] })).toEqual({ decision: "allow", rule: "sleep:done" });
    expect(stopDecision({ ...base, openTasks: undefined })).toEqual({ decision: "allow", rule: "sleep:done" });
    // naming one of two leaves the other open; naming it outside the section does not count
    expect(stopDecision({ ...base, openTasks: [task(1), task(2)], message: report("- b1") }).decision).toBe("block");
    expect(stopDecision({ ...base, openTasks: [task(1)], message: `b1 mentioned here\n${report("nothing")}` }).decision).toBe("block");
  });
  test("the daily budget is the hard brake", () => {
    expect(stopDecision({ ...base, count: 3 })).toEqual({ decision: "allow", rule: "sleep:cap" });
  });
});

describe("hook sleep: stop with open tasks, notice and node report", () => {
  let e: ReturnType<typeof hookEnv>;
  let bin = "";
  afterEach(() => { e.cleanup(); if (bin) removeTempDir(bin); });
  const unix = process.platform === "win32" ? test.skip : test;

  function setup(tasks: number, max = 3) {
    e = hookEnv();
    const sleep = { since: SINCE, until: new Date(Date.now() + 2 * HOUR).toISOString(), projectDir: e.project, maxContinues: max, mainRow: { read: "allow" } };
    writeFileSync(join(e.app, "policy.compiled.json"), JSON.stringify({ ...makeSnapshot(), sleep }));
    const brain = emptyBrain();
    brain.sections.tasks = Array.from({ length: tasks }, (_, i) => task(i + 1));
    const dir = join(e.app, "brain", projectKeyOf(e.project));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "brain.md"), renderBrain(brain));
    // A fake OS notifier first on PATH: records its arguments (the real one would pop a notification).
    bin = realpathSync(mkdtempSync(join(tmpdir(), "cm-bin-")));
    for (const name of ["osascript", "notify-send"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "$@" >> "${join(bin, "notices.txt")}"\n`);
      chmodSync(join(bin, name), 0o755);
    }
    delete (e.env as Record<string, string>).CLAUDE_MANAGER_NO_OS_NOTIFY;
    e.env.PATH = `${bin}:${e.env.PATH}`;
  }
  async function stop(message: string) {
    const stdin = JSON.stringify({ hook_event_name: "Stop", session_id: "sess-1", cwd: e.project, permission_mode: "default", last_assistant_message: message });
    const proc = Bun.spawn(["bun", join(import.meta.dir, "../src/cli.ts"), "hook", "sleep"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    return stdout;
  }
  const notices = () => { try { return readFileSync(join(bin, "notices.txt"), "utf8"); } catch { return ""; } };

  unix("marker + open tasks is sent back; the same set again is accepted, notified, and sent to the node", async () => {
    setup(2);
    const role = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = e.app; // so joinRole writes the subprocess's role file
    try { joinRole("noc-1", { id: "lap1", name: "laptop" }); } finally { if (role === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = role; }
    const first = JSON.parse(await stop(`all done\n${SLEEP_DONE_MARKER}`));
    expect(first.decision).toBe("block");
    expect(first.reason).toContain("Task number 1 to finish; Task number 2 to finish");
    expect(notices()).toBe("");
    expect(await stop(`all done\n${SLEEP_DONE_MARKER}`)).toBe("");
    const text = notices();
    expect(text).toContain("manager stopped during sleep");
    const db = openNodesDb(join(e.app, "nodes", "nodes.db"));
    try {
      const rows = db.query<{ kind: string; title: string }, []>("SELECT kind, title FROM outbox").all();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.kind).toBe("alert");
      expect(rows[0]!.title).toContain("manager stopped during sleep");
    } finally { db.close(); }
  });

  unix("marker with no open tasks is accepted and notified, with no node report without a role", async () => {
    setup(0);
    expect(await stop(`all done\n${SLEEP_DONE_MARKER}`)).toBe("");
    expect(notices()).toContain("its report says done");
    expect(() => openNodesDb(join(e.app, "nodes", "nodes.db")).query("SELECT 1 FROM outbox").all()).not.toThrow(); // db is only created on demand
  });

  unix("budget exhausted: the stop is allowed and the owner is told", async () => {
    setup(2, 0);
    expect(await stop(`all done\n${SLEEP_DONE_MARKER}`)).toBe("");
    expect(notices()).toContain("budget is used up");
  });
});

describe("sleep on while asleep", () => {
  const ctx = useTempHome();
  const iso = (h: number) => new Date(Date.now() + h * HOUR).toISOString();
  async function go(...args: string[]) {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await sleepCommand.run(args);
      return { code, out: log.mock.calls.map((c) => String(c[0])).join("\n") };
    } finally { log.mockRestore(); }
  }

  test("--until / --for / --until off extend the end and keep since, project and today's count; no end flag stays an error", async () => {
    const repo = join(ctx.home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => setProtect(c, "ask"));
    const on = (...a: string[]) => ["on", "--project", repo, "--yes", "--dev-hook", "--max-continues", "7", ...a];
    expect((await go(...on("--until", iso(2)))).out).toContain("Sleep mode on until");
    const before = (await loadConfig()).policy!.sleep!;
    const ext = await go("on", "--for", "10h", "--yes", "--dev-hook");
    expect(ext.code).toBe(0);
    expect(ext.out).toContain("Sleep extended until");
    const after = (await loadConfig()).policy!.sleep!;
    expect(after).toMatchObject({ since: before.since, projectDir: before.projectDir, scope: before.scope, maxContinues: 7 });
    expect(Date.parse(after.until)).toBeGreaterThan(Date.parse(before.until) + 7 * HOUR);
    expect((await go("on", "--until", "off", "--yes", "--dev-hook")).out).toContain("Sleep extended until you wake it");
    expect((await loadConfig()).policy!.sleep!.until).toMatch(/^9999|^2[1-9]\d\d|^[3-9]\d{3}/);
    await expect(go("on", "--yes", "--dev-hook")).rejects.toThrow("already on until"); // nothing to change: still an error
  });
});

describe("sleep error output", () => {
  test("a failing sleep command exits non-zero with the message on stderr only", async () => {
    const e = hookEnv(false);
    try {
      const proc = Bun.spawn(["bun", join(import.meta.dir, "../src/cli.ts"), "sleep", "on"], { env: e.env, stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(code).not.toBe(0);
      expect(out).toBe("");
      expect(err).toContain("not set up yet");
    } finally { e.cleanup(); }
  });
});
