import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_WALK_CAPS, displayPath, walkSize } from "../src/machine/disk.walk.ts";
import { usageJob } from "../src/machine/usage.job.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, slash } from "./test.platform.ts";

const ctx = useTempHome();
const put = (path: string, bytes: number) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "x".repeat(bytes)); };
const allocated = (path: string) => { const s = statSync(path); return s.blocks > 0 ? s.blocks * 512 : s.size; };

describe("walkSize", () => {
  test("sums allocated bytes, counts files and tracks mtimes", async () => {
    const root = join(ctx.home, "w");
    put(join(root, "a.bin"), 10_000);
    put(join(root, "sub", "b.bin"), 20_000);
    utimesSync(join(root, "a.bin"), 1000, 1000);
    utimesSync(join(root, "sub", "b.bin"), 2000, 2000);
    const r = await walkSize(root);
    expect(r).toMatchObject({ files: 2, partial: false, reason: null, oldestMtimeMs: 1_000_000, newestMtimeMs: 2_000_000 });
    expect(r.bytes).toBe(allocated(root) + allocated(join(root, "sub")) + allocated(join(root, "a.bin")) + allocated(join(root, "sub", "b.bin")));
    expect(r.bytes).toBeGreaterThanOrEqual(30_000);
  });

  test("a missing root is zero and not partial", async () => {
    expect(await walkSize(join(ctx.home, "nope"))).toMatchObject({ bytes: 0, files: 0, partial: false, newestMtimeMs: null });
  });

  test("a symlink to a big dir outside counts as itself only", async () => {
    const outside = join(ctx.home, "outside");
    put(join(outside, "big.bin"), 1_000_000);
    const root = join(ctx.home, "w");
    mkdirSync(root);
    symlinkSync(outside, join(root, "link"));
    const r = await walkSize(root);
    expect(r.files).toBe(1);
    expect(r.bytes).toBeLessThan(100_000);
    expect(r.partial).toBe(false);
  });

  test("depth cap sets partial", async () => {
    const root = join(ctx.home, "w");
    put(join(root, "a", "b", "c", "deep.bin"), 100);
    const r = await walkSize(root, { ...DEFAULT_WALK_CAPS, maxDepth: 1 });
    expect(r.partial).toBe(true);
    expect(r.reason).toContain("depth");
    expect(r.files).toBe(0);
    expect((await walkSize(root, { ...DEFAULT_WALK_CAPS, maxDepth: 3 })).partial).toBe(false);
  });

  test("entry cap stops the walk early", async () => {
    const root = join(ctx.home, "w");
    for (let i = 0; i < 100; i++) put(join(root, `f${i}`), 1);
    const r = await walkSize(root, { ...DEFAULT_WALK_CAPS, maxEntries: 20 });
    expect(r.partial).toBe(true);
    expect(r.reason).toContain("entry");
    expect(r.files).toBeLessThan(100);
  });

  test("time cap and abort signal set partial", async () => {
    const root = join(ctx.home, "w");
    for (let i = 0; i < 50; i++) put(join(root, `f${i}`), 1);
    const timed = await walkSize(root, { ...DEFAULT_WALK_CAPS, maxMs: 0 });
    expect(timed).toMatchObject({ partial: true });
    expect(timed.reason).toContain("time");
    const ac = new AbortController();
    ac.abort();
    expect(await walkSize(root, DEFAULT_WALK_CAPS, ac.signal)).toMatchObject({ partial: true, reason: "aborted" });
  });

  test("a file root is measured as a single file", async () => {
    const f = join(ctx.home, "one.bin");
    put(f, 5000);
    expect(await walkSize(f)).toMatchObject({ files: 1, bytes: allocated(f) });
  });
});

test("displayPath hides the home dir", () => {
  expect(displayPath(join(ctx.home, ".claude"))).toBe(join("~", ".claude"));
  expect(displayPath(ctx.home)).toBe("~");
  expect(displayPath("/var/other")).toBe("/var/other");
});

describe("usageJob", () => {
  const fixture = () => {
    put(join(ctx.claude, "projects", "-big", "s1.jsonl"), 50_000);
    put(join(ctx.claude, "projects", "-big", "s2.jsonl"), 50_000);
    put(join(ctx.claude, "projects", "-small", "s3.jsonl"), 1000);
    put(join(ctx.claude, "debug", "d.txt"), 2000);
    put(join(ctx.claude, "history.jsonl"), 3000);
    put(join(ctx.claude, "plugins", "cache", "m", "p", "1.0", ".orphaned_at"), 10);
    put(join(ctx.claude, "plugins", "cache", "m", "p", "2.0", "keep.txt"), 10);
    put(join(ctx.app, "host", "state.json.corrupt-1"), 100);
    put(join(ctx.app, "host", "vault", "x.jsonl"), 100);
  };
  const cleanup = () => usageJob.reset();
  // Keep the job away from the real Claude temp folder.
  const savedTmp = process.env.TMPDIR;
  beforeEach(() => { mkdirSync(join(ctx.home, "tmp")); process.env.TMPDIR = join(ctx.home, "tmp"); });
  // Restored right away: useTempHome's next beforeEach creates its dir under tmpdir().
  afterEach(() => { if (savedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = savedTmp; });

  test("a cold cache answers scanning, then builds the rows and persists usage.json with mode 0600", async () => {
    usageJob.reset();
    fixture();
    expect(usageJob.view().status).toBe("scanning");
    await usageJob.idle();
    const v = usageJob.view();
    expect(v.status).toBe("idle");
    const row = (id: string) => v.rows.find((r) => r.id === id)!;
    expect(row("transcripts")).toMatchObject({ group: "claude", cleanup: "transcripts" });
    expect(slash(row("transcripts").path_display)).toBe("~/.claude/projects");
    expect(row("transcripts").bytes).toBeGreaterThanOrEqual(101_000);
    expect(row("debug-logs").cleanup).toBe("debug-logs");
    expect(row("history").cleanup).toBeNull();
    expect(row("plugin-orphans")).toMatchObject({ cleanup: "plugin-orphans", note: "1 old version(s)" });
    expect(row("plugins").bytes).toBeGreaterThan(0);
    expect(row("cm-leftovers")).toMatchObject({ cleanup: "cm-leftovers", group: "claude-manager", files: 1 });
    expect(row("vault").cleanup).toBe("vault-forgotten");
    expect(row("hint-caches")).toMatchObject({ cleanup: null, path_display: "" });
    expect(v.rows.every((r) => !r.path_display.startsWith(ctx.home))).toBe(true);
    expect(v.projects.map((p) => [p.slug, p.sessions])).toEqual([["-big", 2], ["-small", 1]]);
    expect(slash(v.projects[0]!.path_display)).toBe("~/.claude/projects/-big");
    expect(v.totalBytes).toBe(v.rows.reduce((n, r) => n + r.bytes, 0));
    const file = join(ctx.app, "machine", "usage.json");
    expect(existsSync(file)).toBe(true);
    expectMode(file, 0o600);
    expect(JSON.parse(await Bun.file(file).text()).scannedAt).toBe(v.scannedAt);
    cleanup();
  });

  test("single-flight: start() during a scan is a no-op that still answers scanning", async () => {
    usageJob.reset();
    fixture();
    const a = usageJob.start();
    const b = usageJob.start();
    expect(a.status).toBe("scanning");
    expect(b.status).toBe("scanning");
    await usageJob.idle();
    const first = usageJob.view().scannedAt;
    expect(first).not.toBeNull();
    // A finished scan stays cached: view() never starts another one.
    expect(usageJob.view().scannedAt).toBe(first);
    expect(usageJob.view().status).toBe("idle");
    // start() after completion rescans and replaces the result.
    await new Promise((r) => setTimeout(r, 5));
    expect(usageJob.start().status).toBe("scanning");
    await usageJob.idle();
    expect(usageJob.view().scannedAt).not.toBe(first);
    cleanup();
  });

  test("cold start loads the persisted scan, shows its age and does not rescan", async () => {
    usageJob.reset();
    // Recent: numbers older than 6 h are measured again (machine.usage.smart.test.ts).
    const saved = { status: "idle", scannedAt: new Date().toISOString(), tookMs: 5, rows: [{ id: "x", group: "claude", label: "X", path_display: "~/x", bytes: 7, files: 1, partial: false, cleanup: null, note: null, reclaimBytes: null, reclaimCount: null }], projects: [], totalBytes: 7, error: null, partialReason: null };
    mkdirSync(join(ctx.app, "machine"), { recursive: true });
    writeFileSync(join(ctx.app, "machine", "usage.json"), JSON.stringify(saved));
    const v = usageJob.view();
    expect(v).toMatchObject({ status: "idle", scannedAt: saved.scannedAt, totalBytes: 7 });
    await usageJob.idle();
    expect(usageJob.view().scannedAt).toBe(saved.scannedAt);
    cleanup();
  });

  test("a corrupt usage.json is treated as cold: a scan starts", async () => {
    usageJob.reset();
    mkdirSync(join(ctx.app, "machine"), { recursive: true });
    writeFileSync(join(ctx.app, "machine", "usage.json"), "{not json");
    expect(usageJob.view().status).toBe("scanning");
    await usageJob.idle();
    expect(usageJob.view().status).toBe("idle");
    cleanup();
  });

  test("a hung scan is given up on at the watchdog: the error is masked and running clears so a rescan can start", async () => {
    usageJob.reset({ scan: () => new Promise(() => {}), watchdogMs: 20 });
    expect(usageJob.view().status).toBe("scanning");
    await usageJob.idle(); // would never return without the watchdog
    const v = usageJob.view();
    expect(v.status).toBe("error");
    expect(v.error).toContain("gave up after 20 ms");
    expect(v.error).not.toContain(ctx.home);
    usageJob.reset({ scan: async () => { throw new Error(`cannot read ${ctx.home}/.claude`); } });
    usageJob.start();
    await usageJob.idle();
    expect(usageJob.view().error).toBe("usage scan failed: cannot read ~/.claude");
    usageJob.reset();
  });

  test("the watchdog aborts the walk's signal, and a start() after it waits for that walk to really end", async () => {
    let active = 0, maxActive = 0, calls = 0;
    let finish: () => void = () => {};
    const signals: AbortSignal[] = [];
    usageJob.reset({
      watchdogMs: 20,
      scan: (signal) => {
        calls++; signals.push(signal);
        active++; maxActive = Math.max(maxActive, active);
        // test-only: a walk that ignores the abort until released, like a syscall stuck in the kernel
        return new Promise((resolve) => { finish = () => { active--; resolve({ rows: [], projects: [], partialReason: null }); }; });
      },
    });
    usageJob.start();
    await usageJob.idle();
    expect(signals[0]!.aborted).toBe(true);
    expect(usageJob.view().error).toContain("gave up after 20 ms");
    usageJob.start(); // the first walk is still stuck: this one must not walk beside it
    await new Promise((r) => setTimeout(r, 5));
    expect(calls).toBe(1);
    finish();
    await usageJob.idle();
    expect(calls).toBe(2);
    expect(maxActive).toBe(1);
    finish();
    await usageJob.idle();
    usageJob.reset();
  });

  test("start() during a scan queues one more scan, since the running one predates the change", async () => {
    let n = 0;
    usageJob.reset({ scan: async () => { n++; return { rows: [], projects: [], partialReason: null }; } });
    usageJob.start();
    usageJob.start();
    usageJob.start();
    await usageJob.idle();
    expect(n).toBe(2);
    usageJob.reset();
  });

  test("Crashed writes uses the catalogue's selection: trash and backups are never offered", async () => {
    usageJob.reset();
    put(join(ctx.app, "a.json.tmp"), 100);
    put(join(ctx.app, "trash", "old", "x.tmp"), 100);
    put(join(ctx.app, "backups", "y.tmp"), 100);
    usageJob.start();
    await usageJob.idle();
    expect(usageJob.view().rows.find((r) => r.id === "cm-leftovers")).toMatchObject({ files: 1 });
    cleanup();
  });
});
