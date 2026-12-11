import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNotify, NOTIFY_TITLE_MAX } from "../src/host/notify.ts";

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cm-notify-"));
  await writeFile(
    join(dir, "dump.ts"),
    `import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2]!, JSON.stringify({ e: process.env.CM_EVENT, m: process.env.CM_MANAGER, t: process.env.CM_TITLE, x: process.env.CM_EXTRA }));`,
  );
  await writeFile(join(dir, "hang.ts"), "setInterval(() => {}, 1000);");
  await writeFile(join(dir, "fail.ts"), "process.exit(3);");
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const bun = (script: string, ...args: string[]) => [process.execPath, join(dir, script), ...args];

test("passes the event as env vars, capped and sanitized", async () => {
  const out = join(dir, "out.json");
  const title = "line1\nline2\u0007" + "x".repeat(200);
  const res = await runNotify(bun("dump.ts", out), { kind: "crash", managerId: "abc", title }, { ...process.env, CM_EXTRA: "kept" });
  expect(res).toEqual({ ok: true });
  const got = JSON.parse(await readFile(out, "utf8"));
  expect(got.e).toBe("crash");
  expect(got.m).toBe("abc");
  expect(got.x).toBe("kept");
  expect(got.t).not.toMatch(/[\n\u0007]/);
  expect(got.t.startsWith("line1 line2 ")).toBe(true);
  expect(got.t.length).toBeLessThanOrEqual(NOTIFY_TITLE_MAX);
});

test("kills a command that outlives the timeout", async () => {
  const t0 = Date.now();
  const res = await runNotify(bun("hang.ts"), { kind: "test", managerId: "m", title: "t" }, process.env, 300);
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error).toContain("timed out");
  expect(Date.now() - t0).toBeLessThan(3000);
});

test("a failing command returns an error without throwing", async () => {
  const res = await runNotify(bun("fail.ts"), { kind: "test", managerId: "m", title: "t" });
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error).toContain("code 3");
});

test("an unspawnable command returns an error without throwing", async () => {
  const res = await runNotify(["/nonexistent/cm-notify-bin"], { kind: "test", managerId: "m", title: "t" });
  expect(res.ok).toBe(false);
});

const ev = { kind: "policy_request" as const, managerId: "m", title: "my \"proj\" & $(x)" };
/** A fake spawn that records the command and exits 0: no real notification is ever shown. */
const fake = () => {
  const calls: string[][] = [];
  const spawn = (c: string[]) => { calls.push(c); return { exited: Promise.resolve(0), kill: () => undefined }; };
  return { calls, spawn };
};

test("null command on macOS runs osascript with the text in argv, never in the script", async () => {
  const f = fake();
  expect(await runNotify(null, ev, {}, 1000, { spawn: f.spawn, platform: "darwin" })).toEqual({ ok: true });
  expect(f.calls).toHaveLength(1);
  const [bin, flag, script, text] = f.calls[0]!;
  expect([bin, flag]).toEqual(["osascript", "-e"]);
  expect(script).toContain("on run argv");
  expect(script).toContain('with title "claude-manager"');
  expect(script).not.toContain("proj");
  expect(text).toBe('policy request: my "proj" & $(x)');
});

test("null command on Linux uses notify-send when present, nothing otherwise", async () => {
  const f = fake();
  await runNotify(null, ev, {}, 1000, { spawn: f.spawn, platform: "linux", which: () => "/usr/bin/notify-send" });
  expect(f.calls[0]!.slice(0, 3)).toEqual(["notify-send", "--", "claude-manager"]);
  const g = fake();
  expect(await runNotify(null, ev, {}, 1000, { spawn: g.spawn, platform: "linux", which: () => null })).toEqual({ ok: false, error: "no notifier" });
  expect(await runNotify(null, ev, {}, 1000, { spawn: g.spawn, platform: "win32" })).toEqual({ ok: false, error: "no notifier" });
  expect(g.calls).toHaveLength(0);
});

test("CLAUDE_MANAGER_NO_OS_NOTIFY turns the default off; an explicit command still runs", async () => {
  const f = fake();
  await runNotify(null, ev, { CLAUDE_MANAGER_NO_OS_NOTIFY: "1" }, 1000, { spawn: f.spawn, platform: "darwin" });
  expect(f.calls).toHaveLength(0);
  await runNotify(["my-notifier"], ev, { CLAUDE_MANAGER_NO_OS_NOTIFY: "1" }, 1000, { spawn: f.spawn, platform: "darwin" });
  expect(f.calls).toEqual([["my-notifier"]]);
});

test("a failing OS notifier is reported, not thrown", async () => {
  const spawn = () => ({ exited: Promise.resolve(1), kill: () => undefined });
  const res = await runNotify(null, ev, {}, 1000, { spawn, platform: "darwin" });
  expect(res).toEqual({ ok: false, error: "notify command exited with code 1" });
});

test("no command and no notifier answers not-ok, so escalation never marks it delivered", async () => {
  const env = { CLAUDE_MANAGER_NO_OS_NOTIFY: "1" };
  expect(await runNotify(null, ev, env)).toEqual({ ok: false, error: "no notifier" });
  expect(await runNotify([], ev, env)).toEqual({ ok: false, error: "no notifier" });
});

test("the OS default skips turn_end (and market); an explicit command still gets it", async () => {
  const f = fake();
  const turn = { kind: "turn_end" as const, managerId: "m", title: "proj" };
  expect(await runNotify(null, turn, {}, 1000, { spawn: f.spawn, platform: "darwin" })).toEqual({ ok: true });
  expect(f.calls).toHaveLength(0);
  await runNotify(["my-notifier"], turn, {}, 1000, { spawn: f.spawn });
  expect(f.calls).toEqual([["my-notifier"]]);
  for (const kind of ["approval", "crash", "crash_loop", "policy_request", "job", "node"] as const) await runNotify(null, { ...turn, kind }, {}, 1000, { spawn: f.spawn, platform: "darwin" });
  expect(f.calls).toHaveLength(7);
});
