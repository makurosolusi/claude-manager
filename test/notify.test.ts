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

test("null or empty command is a no-op", async () => {
  expect(await runNotify(null, { kind: "test", managerId: "m", title: "t" })).toEqual({ ok: true });
  expect(await runNotify([], { kind: "test", managerId: "m", title: "t" })).toEqual({ ok: true });
});
