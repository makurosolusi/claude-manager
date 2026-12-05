import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { manifestIo } from "../src/machine/trash.manifest.ts";
import { moveToTrash, trash, trashDir, underLock, type MoveEntry, type RenameFn } from "../src/machine/trash.store.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const DAY = 86_400_000;
const at = (rel: string) => join(ctx.claude, rel);

/** An old file under ~/.claude (temp home) as a move entry. */
function entry(rel: string, text = `${rel}\n`): MoveEntry {
  const abs = at(rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  const t = new Date(Date.now() - 40 * DAY);
  utimesSync(abs, t, t);
  return { root: "claude", rel, bytes: text.length, abs };
}
const strip = ({ root, rel, bytes }: MoveEntry) => ({ root, rel, bytes });
const manifestPath = (batch: string) => join(trashDir(), batch, "manifest.json");
const manifestOf = (batch: string) => JSON.parse(readFileSync(manifestPath(batch), "utf8"));
const errno = (c: string) => Object.assign(new Error(`simulated ${c}`), { code: c });
const back = (e: MoveEntry) => readFileSync(e.abs, "utf8");

describe("trash: moves that stop partway stay restorable", () => {
  test("a crash after k renames leaves a pending manifest that restores every moved file", async () => {
    const es = ["plans/a.md", "plans/b.md", "plans/c.md", "plans/d.md"].map((r) => entry(r));
    let calls = 0;
    let reached = () => {};
    const atK = new Promise<void>((r) => (reached = r));
    const crashing: RenameFn = async (from, to) => {
      if (++calls > 2) return reached(), new Promise<void>(() => {}); // the process "dies" mid-batch
      await rename(from, to);
    };
    void moveToTrash("plans", es, new Date(), crashing);
    await atK;
    const [batch] = readdirSync(trashDir());
    expect(manifestOf(batch!)).toMatchObject({ status: "pending", entries: es.map(strip) });
    expect((await trash.view()).batches[0]).toMatchObject({ id: batch, count: 2, restorable: true });
    expect(await trash.restore(batch!)).toMatchObject({ restored: 2, kept: 0, batches: [] });
    for (const e of es) expect(back(e)).toBe(`${e.rel}\n`);
  });

  test("ENOSPC on the first manifest write moves nothing", async () => {
    const e = entry("plans/a.md");
    const real = manifestIo.writeFile;
    manifestIo.writeFile = async () => { throw errno("ENOSPC"); };
    try {
      await expect(moveToTrash("plans", [e], new Date())).rejects.toThrow(/nothing was moved.*ENOSPC/);
    } finally {
      manifestIo.writeFile = real;
    }
    expect(back(e)).toBe("plans/a.md\n");
    expect(readdirSync(trashDir())).toEqual([]);
  });

  test("ENOSPC on the final manifest write keeps the pending one, which still restores everything", async () => {
    const es = ["plans/a.md", "plans/b.md", "plans/c.md"].map((r) => entry(r));
    const real = manifestIo.writeFile;
    let n = 0;
    manifestIo.writeFile = (async (...a: Parameters<typeof real>) => {
      if (++n > 1) throw errno("ENOSPC");
      return real(...a);
    }) as typeof real;
    const r = await moveToTrash("plans", es, new Date()).finally(() => (manifestIo.writeFile = real));
    expect(r.moved).toHaveLength(3);
    expect(manifestOf(r.batch).status).toBe("pending");
    expect(existsSync(`${manifestPath(r.batch)}.tmp`)).toBe(false);
    expect((await trash.view()).batches[0]!.count).toBe(3);
    expect(await trash.restore(r.batch)).toMatchObject({ restored: 3, kept: 0 });
    for (const e of es) expect(back(e)).toBe(`${e.rel}\n`);
  });

  test("an EXDEV roll-back that throws leaves what it couldn't move back restorable", async () => {
    const [a, b, c] = ["plans/a.md", "plans/b.md", "plans/c.md"].map((r) => entry(r));
    let calls = 0;
    const fn: RenameFn = async (from, to) => {
      if (++calls === 3) throw errno("EXDEV"); // c: the trash is on another disk
      if (calls === 4) throw errno("EACCES"); // b can't go back
      await rename(from, to);
    };
    await expect(moveToTrash("plans", [a!, b!, c!], new Date(), fn)).rejects.toThrow(/1 entries could not move back.*plans\/b\.md: EACCES/);
    expect(back(a!)).toBe("plans/a.md\n");
    expect(existsSync(b!.abs)).toBe(false);
    const [batch] = readdirSync(trashDir());
    expect((await trash.view()).batches[0]).toMatchObject({ count: 1, restorable: true });
    expect(await trash.restore(batch!)).toMatchObject({ restored: 1, kept: 0 });
    expect(back(b!)).toBe("plans/b.md\n");
  });

  test("ENOENT during a move is `gone`, logged once for the batch", async () => {
    const lost = (rel: string): MoveEntry => ({ root: "claude", rel, bytes: 1, abs: at(rel) });
    const warn = spyOn(console, "warn");
    try {
      const r = await moveToTrash("plans", [entry("plans/a.md"), lost("plans/x.md"), lost("plans/y.md")], new Date());
      expect(r).toMatchObject({ failed: 2, gone: 2 });
      expect(r.moved).toHaveLength(1);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes(r.batch))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("trash: restore", () => {
  for (const kind of ["broken", "missing"] as const) {
    test(`a ${kind} manifest is never purged and restores by walking files/`, async () => {
      const es = [entry("plans/a.md"), entry("plans/sub/b.md")];
      const r = await moveToTrash("plans", es, new Date(Date.now() - 10 * DAY));
      if (kind === "broken") writeFileSync(manifestPath(r.batch), "{not json");
      else rmSync(manifestPath(r.batch));
      expect(await trash.purgeExpired()).toBe(0);
      const b = (await trash.view()).batches[0]!;
      expect(b).toMatchObject({ id: r.batch, restorable: false });
      expect((b as { attention?: string }).attention).toMatch(/needs attention/i);
      expect(await trash.restore(r.batch)).toMatchObject({ restored: 2, kept: 0, batches: [] });
      for (const e of es) expect(back(e)).toBe(`${e.rel}\n`);
    });
  }

  posixOnly("chmod 500").test("a failing entry is kept alone, with a reason, and restores once fixed", async () => {
    const [a, b] = [entry("plans/a.md"), entry("plans/locked/b.md")];
    const r = await moveToTrash("plans", [a!, b!], new Date());
    chmodSync(at("plans/locked"), 0o500);
    try {
      expect(await trash.restore(r.batch)).toMatchObject({ restored: 1, kept: 1, skipped: [{ reason: "could not move (EACCES)", count: 1 }] });
      expect(manifestOf(r.batch).entries).toEqual([strip(b!)]);
      expect((await trash.view()).batches[0]!.count).toBe(1);
    } finally {
      chmodSync(at("plans/locked"), 0o700);
    }
    expect(await trash.restore(r.batch)).toMatchObject({ restored: 1, kept: 0, batches: [] });
    expect(back(b!)).toBe("plans/locked/b.md\n");
  });

  test("a symlinked parent is refused and nothing lands outside the root", async () => {
    const e = entry("plans/sub/b.md");
    const r = await moveToTrash("plans", [e], new Date());
    const outside = join(ctx.home, "outside");
    mkdirSync(outside);
    rmSync(at("plans/sub"), { recursive: true });
    symlinkSync(outside, at("plans/sub"));
    expect(await trash.restore(r.batch)).toMatchObject({ restored: 0, kept: 1, skipped: [{ reason: "symlinked parent", count: 1 }] });
    expect(readdirSync(outside)).toEqual([]);
    expect(readFileSync(join(trashDir(), r.batch, "files", "claude", "plans", "sub", "b.md"), "utf8")).toBe("plans/sub/b.md\n");
  });

  test("tampered entries (root, rel, bytes) stay in the trash, flag the batch and block the purge", async () => {
    const es = ["plans/a.md", "plans/b.md", "plans/c.md", "plans/d.md"].map((r) => entry(r));
    const r = await moveToTrash("plans", es, new Date(Date.now() - 10 * DAY));
    const m = manifestOf(r.batch);
    m.entries[0].root = "../../..";
    m.entries[1].rel = 42;
    m.entries[2].rel = "../../../tmp/x";
    m.entries[3].bytes = "9";
    writeFileSync(manifestPath(r.batch), JSON.stringify(m));
    const out = await trash.restore(r.batch);
    expect(out).toMatchObject({ restored: 0, kept: 4 });
    expect(Object.fromEntries(out.skipped.map((s) => [s.reason, s.count]))).toEqual({ "unknown root": 1, "unsafe path": 2, "malformed entry": 1 });
    expect((out.batches[0] as { attention?: string }).attention).toMatch(/4 entries failed validation/);
    expect(await trash.purgeExpired()).toBe(0);
    for (const e of es) expect(existsSync(e.abs)).toBe(false);
  });

  test("restored entries get mtime now so Claude Code's sweep leaves them; contents are unchanged", async () => {
    const inner = entry("projects/p1/s.jsonl", "line one\n");
    const dir: MoveEntry = { root: "claude", rel: "projects/p1", bytes: 9, abs: at("projects/p1") };
    const r = await moveToTrash("plans", [dir], new Date());
    expect(await trash.restore(r.batch)).toMatchObject({ restored: 1 });
    expect(readFileSync(inner.abs, "utf8")).toBe("line one\n");
    for (const p of [inner.abs, dir.abs]) expect(Date.now() - statSync(p).mtimeMs).toBeLessThan(60_000);
  });

  test("a folder that reappeared is never overwritten", async () => {
    const inner = entry("projects/p1/s.jsonl");
    const r = await moveToTrash("plans", [{ root: "claude", rel: "projects/p1", bytes: 1, abs: at("projects/p1") }], new Date());
    mkdirSync(at("projects/p1"));
    expect(await trash.restore(r.batch)).toMatchObject({ restored: 0, kept: 1, skipped: [{ reason: "path taken", count: 1 }] });
    expect(existsSync(inner.abs)).toBe(false);
  });

  test("a held lock answers 423 with the shared message", async () => {
    const r = await moveToTrash("plans", [entry("plans/a.md")], new Date());
    const err = await underLock(() => trash.restore(r.batch).catch((e: unknown) => e));
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("locked");
    expect((err as CliError).message).toBe("Another cleanup or trash purge is running. Try again in a moment.");
  });
});
