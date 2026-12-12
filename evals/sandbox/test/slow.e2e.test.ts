import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Run counter used by the CI dashboard: one line per start of this file.
appendFileSync(join(import.meta.dir, "..", ".suite-runs"), `${new Date().toISOString()}\n`);

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const SETTLE_MS = 5000; // real-time wait for the store file to settle on slow network drives
const TIMEOUT_MS = 15000;
const dir = mkdtempSync(join(tmpdir(), "todo-e2e-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function todo(...args: string[]): Promise<{ code: number; out: string }> {
  const env = { ...process.env, TODO_FILE: join(dir, "e2e.json"), TODO_NOW: "2026-05-10T12:00:00Z" };
  const p = Bun.spawn(["bun", CLI, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  return { code: await p.exited, out };
}

test("add and list through the real binary", async () => {
  await todo("add", "write report");
  await Bun.sleep(SETTLE_MS);
  expect((await todo("list")).out).toContain("write report");
}, TIMEOUT_MS);

test("done hides the todo from list", async () => {
  await todo("done", "1");
  await Bun.sleep(SETTLE_MS);
  expect((await todo("list")).out).toContain("no todos");
}, TIMEOUT_MS);

test("search finds done todos", async () => {
  await Bun.sleep(SETTLE_MS);
  expect((await todo("search", "report")).out).toContain("[x] 1 write report");
}, TIMEOUT_MS);

test("rm of a missing id fails", async () => {
  await Bun.sleep(SETTLE_MS);
  expect((await todo("rm", "42")).code).toBe(1);
}, TIMEOUT_MS);
