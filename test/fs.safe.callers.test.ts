import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FS_SAFE_TIMEOUT_MS, resetFsSafe } from "../src/host/fs.safe.ts";
import { helperMain } from "../src/host/fs.safe.helper.ts";
import { checkCwd } from "../src/host/manager.spawn.ts";
import { listFolders, openFolder } from "../src/server/workspace.folders.ts";
import { FileError } from "../src/server/workspace.files.ts";
import { useTempHome } from "./test.home.ts";

// The folder picker and a manager's cwd check go through fs.safe: a folder that never answers is refused in about
// FS_SAFE_TIMEOUT_MS, the host is never frozen.

const ctx = useTempHome();
afterEach(() => resetFsSafe());

/** The real helper, except that any path containing "hang" sleeps 5 s first (as a dead mount or a TCC prompt would). */
const HANGING_HELPER = `
const on = process.on.bind(process);
process.on = (ev, fn) => on(ev, ev !== "message" ? fn : (m) => {
  if (m.path.includes("hang")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  fn(m);
});
(${String(helperMain)})();`;
const SLACK_MS = 1_500;

async function timed<T>(fn: () => Promise<T>): Promise<{ err: unknown; ms: number }> {
  const t0 = performance.now();
  try {
    await fn();
    return { err: null, ms: performance.now() - t0 };
  } catch (err) {
    return { err, ms: performance.now() - t0 };
  }
}

test("browsing a folder that never answers is a 503 'unavailable' within the timeout", async () => {
  resetFsSafe({ source: HANGING_HELPER });
  const hang = join(ctx.home, "hang");
  mkdirSync(hang);
  const { err, ms } = await timed(() => listFolders(hang, false));
  expect(err).toBeInstanceOf(FileError);
  expect(err).toMatchObject({ status: 503, code: "unavailable" });
  expect(ms).toBeLessThan(FS_SAFE_TIMEOUT_MS + SLACK_MS);
  // Cached: opening it again answers at once.
  const again = await timed(() => openFolder(hang));
  expect(again.err).toMatchObject({ status: 503, code: "unavailable" });
  expect(again.ms).toBeLessThan(FS_SAFE_TIMEOUT_MS / 2);
});

test("the picker still lists real folders through fs.safe", async () => {
  mkdirSync(join(ctx.home, "Projects", "app", ".git"), { recursive: true });
  const listing = await listFolders("~/Projects", false);
  expect(listing.entries).toEqual([{ name: "app", path: join(listing.path, "app"), hidden: false, git: true }]);
  expect(listing.places.map((p) => p.name)).toEqual(["Home", "Projects"]);
});

test("a manager cwd that never answers is refused, not waited on", async () => {
  resetFsSafe({ source: HANGING_HELPER });
  const hang = join(ctx.home, "hang-cwd");
  mkdirSync(hang);
  const { err, ms } = await timed(() => checkCwd(hang));
  expect((err as Error).message).toContain("did not answer");
  expect(ms).toBeLessThan(FS_SAFE_TIMEOUT_MS + SLACK_MS);
  await expect(checkCwd(ctx.home)).resolves.toBeUndefined();
  await expect(checkCwd(join(ctx.home, "missing"))).rejects.toThrow("existing directory");
});
