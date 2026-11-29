import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { previewCleanup, runCleanup, type CleanupDeps } from "../src/machine/cleanup.service.ts";
import { moveToTrash, trash, trashDir, TRASH_RETENTION_DAYS } from "../src/machine/trash.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const DAY = 86_400_000;

function put(path: string, ageDays: number, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  const t = new Date(Date.now() - ageDays * DAY);
  utimesSync(path, t, t);
  return path;
}
const plan = (name: string) => join(ctx.claude, "plans", name);
const deps = (over: CleanupDeps = {}): CleanupDeps => ({ projects: () => [], managed: () => [], liveClaude: async () => [], ...over });

/** Two old plan files moved to the trash; returns the batch id. */
async function trashTwo(over: CleanupDeps = {}): Promise<string> {
  put(plan("a.md"), 40, "alpha\n");
  put(join(ctx.claude, "plans", "sub", "b.md"), 40, "beta\n");
  const old = new Date(Date.now() - 40 * DAY);
  utimesSync(join(ctx.claude, "plans", "sub"), old, old);
  const p = await previewCleanup("plans", undefined, deps(over));
  return (await runCleanup(p.planId, deps(over))).batch;
}
async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof CliError) return err.reason;
    throw err;
  }
  throw new Error("expected a CliError");
}

describe("trash", () => {
  test("move and restore round-trip byte for byte, with the §7.2 layout and modes", async () => {
    const batch = await trashTwo();
    expect(await Bun.file(plan("a.md")).exists()).toBe(false);
    const dir = join(trashDir(), batch);
    expect(batch).toMatch(/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-plans-[0-9a-f]{8}$/);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(trashDir()).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "manifest.json")).mode & 0o777).toBe(0o600);
    const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    expect(m.item).toBe("plans");
    expect(m.entries.map((e: { root: string; rel: string }) => `${e.root}:${e.rel}`).sort()).toEqual(["claude:plans/a.md", "claude:plans/sub"]);
    expect(readFileSync(join(dir, "files", "claude", "plans", "sub", "b.md"), "utf8")).toBe("beta\n");

    const v = await trash.view();
    expect(v.retentionDays).toBe(TRASH_RETENTION_DAYS);
    expect(v.batches).toHaveLength(1);
    expect(v.batches[0]).toMatchObject({ id: batch, item: "plans", count: 2, restorable: true });
    expect(Date.parse(v.batches[0]!.expiresAt) - Date.parse(v.batches[0]!.createdAt)).toBe(7 * DAY);
    expect(v.totalBytes).toBeGreaterThan(0);

    expect((await trash.restore(batch)).batches).toHaveLength(0);
    expect(readFileSync(plan("a.md"), "utf8")).toBe("alpha\n");
    expect(readFileSync(join(ctx.claude, "plans", "sub", "b.md"), "utf8")).toBe("beta\n");
    expect(await Bun.file(dir).exists()).toBe(false);
  });

  test("restore skips an entry whose original path exists again", async () => {
    const batch = await trashTwo();
    put(plan("a.md"), 0, "new one\n");
    const v = await trash.restore(batch);
    expect(readFileSync(plan("a.md"), "utf8")).toBe("new one\n");
    expect(readFileSync(join(ctx.claude, "plans", "sub", "b.md"), "utf8")).toBe("beta\n");
    expect(v.batches).toHaveLength(1);
    expect(v.batches[0]!.count).toBe(1);
    expect(readFileSync(join(trashDir(), batch, "files", "claude", "plans", "a.md"), "utf8")).toBe("alpha\n");
  });

  test("purge removes batches only after 7 days", async () => {
    const t0 = Date.now();
    await trashTwo({ now: () => t0 });
    expect(await trash.purgeExpired(t0 + 6 * DAY)).toBe(0);
    expect(await trash.purgeExpired(t0 + 7 * DAY)).toBe(1);
    expect((await trash.view()).batches).toHaveLength(0);
  });

  test("EXDEV moves everything back and answers 409", async () => {
    put(plan("a.md"), 40, "alpha\n");
    put(plan("b.md"), 40, "beta\n");
    let calls = 0;
    const crossDevice = async (from: string, to: string) => {
      if (++calls === 2) throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
      await rename(from, to);
    };
    const p = await previewCleanup("plans", undefined, deps());
    const err = await runCleanup(p.planId, deps({ rename: crossDevice })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("conflict");
    expect((err as CliError).message).toBe("trash is on another disk; nothing was moved");
    expect(readFileSync(plan("a.md"), "utf8")).toBe("alpha\n");
    expect(readFileSync(plan("b.md"), "utf8")).toBe("beta\n");
    expect(readdirSync(trashDir())).toEqual([]);
  });

  test("concurrent purges are serialized by the lock", async () => {
    const now = new Date(Date.now() - 10 * DAY);
    for (const n of ["x", "y", "z"]) {
      const abs = put(plan(n), 40, n);
      await moveToTrash("plans", [{ root: "claude", rel: `plans/${n}`, bytes: 1, abs }], now);
    }
    const counts = await Promise.all([trash.purgeExpired(), trash.purgeExpired(), trash.purgeExpired()]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(3);
    expect(readdirSync(trashDir())).toEqual([]);
  });

  test("empty one batch or all; unknown or unsafe batch ids are 404", async () => {
    const first = await trashTwo();
    put(plan("c.md"), 40, "gamma\n");
    const p = await previewCleanup("plans", undefined, deps());
    await runCleanup(p.planId, deps());
    expect((await trash.view()).batches).toHaveLength(2);
    expect((await trash.empty(first)).batches).toHaveLength(1);
    expect((await trash.empty("all")).batches).toHaveLength(0);
    expect(await reason(trash.empty(first))).toBe("not_found");
    expect(await reason(trash.restore("../../etc"))).toBe("not_found");
  });
});
