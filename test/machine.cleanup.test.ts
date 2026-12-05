import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { withFileLock } from "../src/storage/file.lock.ts";
import { CLEANUP_IDS } from "../src/machine/cleanup.catalog.ts";
import { previewCleanup, runCleanup, PLAN_TTL_MS, type CleanupDeps } from "../src/machine/cleanup.service.ts";
import { parseLiveClaude, type LiveClaude } from "../src/machine/cleanup.protect.ts";
import { machineLockPath } from "../src/machine/trash.store.ts";
import type { CleanupId } from "../src/server/machine.types.ts";
import { useTempHome } from "./test.home.ts";
import { slash, posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const DAY = 86_400_000;
const HOUR = 3_600_000;
// test-only session ids
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const S3 = "33333333-3333-4333-8333-333333333333";

/** Writes `path` (and its parents) with mtime `ageDays` ago. */
function put(path: string, ageDays: number, text = "x"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  age(path, ageDays);
  return path;
}
function age(path: string, ageDays: number): void {
  const t = new Date(Date.now() - ageDays * DAY);
  utimesSync(path, t, t);
}
const c = (...p: string[]) => join(ctx.claude, ...p);
const cm = (...p: string[]) => join(ctx.app, ...p);

function deps(over: CleanupDeps = {}, live: LiveClaude[] = []): CleanupDeps {
  return { projects: () => [], managed: () => [join(ctx.home, "managed", "managed-settings.json")], liveClaude: async () => live, ...over };
}
const preview = (item: CleanupId, n?: number, d = deps()) => previewCleanup(item, n, d);
const names = (sample: string[]) => sample.map((s) => s.split(/[\\/]/).pop()).sort();
async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof CliError) return err.reason;
    throw err;
  }
  throw new Error("expected a CliError");
}

describe("catalogue selectors", () => {
  test("transcripts: older than N, orphaned copies, session dirs; never memory/", async () => {
    put(c("projects", "p", `${S1}.jsonl`), 40);
    put(c("projects", "p", `${S2}.jsonl`), 5);
    put(c("projects", "p", `${S3}.jsonl.orphaned-1`), 40);
    put(c("projects", "p", S1, "subagents", "a.jsonl"), 40);
    age(c("projects", "p", S1), 40);
    put(c("projects", "p", "memory", "MEMORY.md"), 400);
    age(c("projects", "p", "memory"), 400);
    put(c("projects", "p", "notes.txt"), 400);
    const r = await preview("transcripts");
    expect(r.retentionDays).toBe(30);
    expect(r.olderThanDays).toBe(30);
    expect(names(r.sample)).toEqual([S1, `${S1}.jsonl`, `${S3}.jsonl.orphaned-1`]);
    expect(r.sample.every((s) => slash(s).startsWith("~/"))).toBe(true);
    const r1 = await preview("transcripts", 2);
    expect(r1.count).toBe(4);
    expect(r1.sample.some((s) => s.includes("memory"))).toBe(false);
  });

  test("file-history: the newest file inside decides", async () => {
    put(c("file-history", S1, "a"), 40);
    age(c("file-history", S1), 40);
    put(c("file-history", S2, "a"), 40);
    put(c("file-history", S2, "b"), 2);
    age(c("file-history", S2), 40);
    expect(names((await preview("file-history")).sample)).toEqual([S1]);
  });

  test("shell-snapshots: written before the oldest running claude started, minus an hour", async () => {
    put(c("shell-snapshots", "old.sh"), 12);
    put(c("shell-snapshots", "mid.sh"), 9);
    const live = [{ argv: "claude", startMs: Date.now() - 10 * DAY }, { argv: "claude -c", startMs: Date.now() - 2 * DAY }];
    expect(names((await preview("shell-snapshots", undefined, deps({}, live))).sample)).toEqual(["old.sh"]);
    expect((await preview("shell-snapshots")).count).toBe(2);
  });

  test("debug-logs older than a day; legacy dirs whole", async () => {
    put(c("debug", "a.txt"), 3);
    put(c("debug", "b.txt"), 0.5);
    put(c("todos", "t.json"), 5);
    put(c("statsig", "s"), 5);
    put(c("logs", "l"), 5);
    put(c("image-cache", "i.png"), 5);
    expect(names((await preview("debug-logs")).sample)).toEqual(["a.txt"]);
    expect((await preview("legacy-dirs")).count).toBe(4);
  });

  test("plans, paste-cache and session-env older than N", async () => {
    for (const d of ["plans", "paste-cache", "session-env"] as const) {
      put(c(d, "old"), 40);
      put(c(d, "new"), 10);
      expect(names((await preview(d)).sample)).toEqual(["old"]);
      expect((await preview(d, 7)).count).toBe(2);
    }
  });

  test("plugin-orphans: only versions orphaned before the oldest running claude", async () => {
    const v = (ver: string) => c("plugins", "cache", "mkt", "plug", ver);
    put(join(v("1.0.0"), "plugin.json"), 10);
    put(join(v("1.0.0"), ".orphaned_at"), 5);
    put(join(v("1.1.0"), "plugin.json"), 10);
    put(join(v("1.1.0"), ".orphaned_at"), 2);
    put(join(v("2.0.0"), "plugin.json"), 10);
    for (const ver of ["1.0.0", "1.1.0", "2.0.0"]) age(v(ver), 2);
    const live = [{ argv: "claude", startMs: Date.now() - 3 * DAY }];
    expect(names((await preview("plugin-orphans", undefined, deps({}, live))).sample)).toEqual(["1.0.0"]);
    expect(names((await preview("plugin-orphans")).sample)).toEqual(["1.0.0", "1.1.0"]);
  });

  test("vault-forgotten: copies of sessions that are no longer manager records", async () => {
    put(cm("host", "vault", `${S1}.jsonl`), 40);
    put(cm("host", "vault", `${S1}.meta.json`), 40);
    put(cm("host", "vault", `${S2}.jsonl`), 40);
    put(cm("host", "state.json"), 0, JSON.stringify({ version: 1, managers: [{ id: S2 }], pins: {} }));
    const r = await preview("vault-forgotten");
    expect(names(r.sample)).toEqual([`${S1}.jsonl`, `${S1}.meta.json`]);
    expect(r.protectedSkipped).toBe(1);
  });

  test("cm-leftovers: stale .tmp and old corrupt state; never the trash or backups", async () => {
    put(cm("host", "state.json.123.tmp"), 2);
    put(cm("host", "fresh.tmp"), 0.5);
    put(cm("host", "state.json.corrupt-a"), 40);
    put(cm("host", "state.json.corrupt-b"), 10);
    put(cm("trash", "x", "files", "y.tmp"), 40);
    put(cm("backups", "z.tmp"), 40);
    put(cm("a", "b", "c", "deep.tmp"), 40);
    expect(names((await preview("cm-leftovers")).sample)).toEqual(["state.json.123.tmp", "state.json.corrupt-a"]);
  });

  test("backups/ is never offered by any item", async () => {
    for (const p of [c("backups", "settings.json.bak"), c("backups", `${S1}.jsonl`), cm("backups", "b.tmp")]) put(p, 400);
    for (const id of CLEANUP_IDS) {
      const r = await preview(id, 1);
      expect(r.sample.filter((s) => s.includes("backups"))).toEqual([]);
    }
  });
});

describe("protection", () => {
  test("state.json, owned.json, sessions/*, live argv and recent writes are kept; memory/ never offered", async () => {
    const ids = ["a1", "a2", "a3", "a4", "a5"].map((x, i) => `${String(i + 4).repeat(8)}-0000-4000-8000-00000000000${i}`);
    for (const id of [...ids, S1]) put(c("projects", "p", `${id}.jsonl`), 40);
    put(c("projects", "p", `${S2}.jsonl`), 0.5);
    put(cm("host", "state.json"), 0, JSON.stringify({ version: 1, managers: [{ id: ids[0] }], pins: {} }));
    put(cm("host", "owned.json"), 0, JSON.stringify({ [ids[1]!]: 42 }));
    put(c("sessions", "123.json"), 0, JSON.stringify({ pid: 123, sessionId: ids[2] }));
    put(c("sessions", `${ids[3]}.json`), 0, "{broken");
    put(c("projects", "p", "memory", "MEMORY.md"), 400);
    const live = [{ argv: `claude --resume ${ids[4]}`, startMs: Date.now() - HOUR }];
    const r = await preview("transcripts", 1, deps({}, live));
    expect(names(r.sample)).toEqual([`${S1}.jsonl`]);
    expect(r.protectedSkipped).toBe(5);
  });

  test("an unreadable sessions entry protects everything (fail closed)", async () => {
    put(c("projects", "p", `${S1}.jsonl`), 40);
    mkdirSync(c("sessions", "weird"), { recursive: true });
    const r = await preview("transcripts");
    expect(r.count).toBe(0);
    expect(r.protectedSkipped).toBe(1);
  });

  posixOnly("chmod 000").test("a dir whose walk is partial is never selected", async () => {
    put(c("plans", "whole", "f"), 40);
    put(c("plans", "locked", "inner", "f"), 40);
    for (const d of [c("plans", "whole"), c("plans", "locked", "inner"), c("plans", "locked")]) age(d, 40);
    chmodSync(c("plans", "locked", "inner"), 0o000);
    try {
      const r = await preview("plans");
      if (process.getuid?.() === 0) return; // root reads a 000 dir anyway
      expect(names(r.sample)).toEqual(["whole"]);
      expect(r.protectedSkipped).toBe(1);
    } finally {
      chmodSync(c("plans", "locked", "inner"), 0o700);
    }
  });

  test("live claude is read with orphans.isClaude: native installer and npm cli.js shapes", () => {
    const out = [
      "  01:00 /Users/me/.local/share/claude/versions/2.1.0 --resume " + S1,
      "  01:00 node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume " + S2,
      "  01:00 claude -c",
      "  01:00 vim claude.md",
    ].join("\n");
    expect(parseLiveClaude(out, Date.now()).map((p) => p.argv.split(" ")[0])).toEqual(["/Users/me/.local/share/claude/versions/2.1.0", "node", "claude"]);
    expect(() => parseLiveClaude("\n", Date.now())).toThrow("ps printed nothing");
  });

  test("a failing process listing protects everything (fail closed)", async () => {
    put(c("debug", "a.txt"), 3);
    const r = await preview("debug-logs", undefined, deps({ liveClaude: async () => { throw new Error("ps failed"); } }));
    expect(r.count).toBe(0);
  });
});

describe("retention R", () => {
  const managedPath = () => join(ctx.home, "managed", "managed-settings.json");
  const project = () => {
    const root = join(ctx.home, "proj");
    mkdirSync(join(root, ".git"), { recursive: true });
    return { cwd: root, root, name: "proj", path_display: "~/proj", manager: false };
  };

  test("a managed value wins, even below 30 and with a broken lower file", async () => {
    put(managedPath(), 0, JSON.stringify({ cleanupPeriodDays: 3 }));
    put(c("settings.json"), 0, "{ not json");
    const r = await preview("transcripts");
    expect(r.retentionDays).toBe(3);
    expect(r.blocked).toBeNull();
  });

  test("otherwise the max across user, project and local files, and 30", async () => {
    expect((await preview("plans")).retentionDays).toBe(30);
    put(c("settings.json"), 0, JSON.stringify({ cleanupPeriodDays: 40 }));
    expect((await preview("plans")).retentionDays).toBe(40);
    const p = project();
    put(join(p.root, ".claude", "settings.local.json"), 0, JSON.stringify({ cleanupPeriodDays: 90 }));
    put(join(p.root, ".claude", "settings.json"), 0, JSON.stringify({ cleanupPeriodDays: 60 }));
    expect((await preview("plans", undefined, deps({ projects: () => [p] }))).retentionDays).toBe(90);
  });

  test("a broken settings file blocks the retention items, and the run answers 409", async () => {
    const p = project();
    put(join(p.root, ".claude", "settings.json"), 0, "{ nope");
    put(c("plans", "old"), 40);
    put(c("debug", "a.txt"), 3);
    const d = deps({ projects: () => [p] });
    for (const id of ["transcripts", "file-history", "plans", "paste-cache", "session-env"] as const) {
      const r = await previewCleanup(id, undefined, d);
      expect(slash(r.blocked ?? "")).toBe("Can't tell Claude Code's retention period: ~/proj/.claude/settings.json doesn't parse. Fix it first.");
      expect(r.retentionDays).toBeNull();
      expect(r.count).toBe(0);
    }
    const blocked = await previewCleanup("plans", 1, d);
    expect(await reason(runCleanup(blocked.planId, d))).toBe("conflict");
    const debug = await previewCleanup("debug-logs", undefined, d);
    expect(debug.blocked).toBeNull();
    expect(debug.count).toBe(1);
  });
});

describe("plans and runs", () => {
  test("bad input is 400, an unknown plan 404, an expired plan 410", async () => {
    expect(await reason(previewCleanup("nope" as CleanupId))).toBe("invalid");
    expect(await reason(preview("plans", 0))).toBe("invalid");
    expect(await reason(preview("plans", 1.5))).toBe("invalid");
    expect(await reason(runCleanup("no-such-plan"))).toBe("not_found");
    expect(await reason(previewCleanup("plans", undefined, { ...deps(), projects: undefined }))).toBe("server"); // never guesses R without projects
    put(c("plans", "old"), 40);
    const t0 = Date.now();
    const r = await preview("plans", undefined, deps({ now: () => t0 }));
    expect(Date.parse(r.expiresAt)).toBe(t0 + PLAN_TTL_MS);
    expect(await reason(runCleanup(r.planId, deps({ now: () => t0 + PLAN_TTL_MS + 1 })))).toBe("gone");
    expect(await reason(runCleanup(r.planId, deps()))).toBe("not_found");
  });

  test("a run moves the selection; an entry changed after the preview is skipped", async () => {
    for (const n of ["a", "b", "c", "d"]) put(c("plans", n), 40);
    const r = await preview("plans");
    expect(r.count).toBe(4);
    age(c("plans", "b"), 0); // written again since the preview
    rmSync(c("plans", "c"));
    put(c("plans", "tmp-d"), 40);
    renameSync(c("plans", "tmp-d"), c("plans", "d")); // same name, different file
    const out = await runCleanup(r.planId, deps());
    expect(out.moved).toBe(1);
    expect(out.skipped.sort((x, y) => x.reason.localeCompare(y.reason))).toEqual([
      { reason: "changed", count: 2 }, { reason: "gone", count: 1 },
    ]);
    expect(await Bun.file(c("plans", "a")).exists()).toBe(false);
    expect(await Bun.file(c("plans", "b")).exists()).toBe(true);
    expect(await Bun.file(c("plans", "d")).exists()).toBe(true);
    expect(await reason(runCleanup(r.planId, deps()))).toBe("not_found"); // a plan runs once
  });

  test("a session that started after the preview is protected at run time", async () => {
    put(c("projects", "p", `${S1}.jsonl`), 40);
    const r = await preview("transcripts");
    expect(r.count).toBe(1);
    const out = await runCleanup(r.planId, deps({}, [{ argv: `claude --resume ${S1}`, startMs: Date.now() }]));
    expect(out).toMatchObject({ moved: 0, skipped: [{ reason: "protected", count: 1 }] });
  });

  test("a session that starts between two moves is protected at its own move; a failed check protects the rest", async () => {
    for (const s of [S1, S2]) put(c("projects", "p", `${s}.jsonl`), 40);
    const live: LiveClaude[] = [];
    const start = async (from: string, to: string) => {
      await rename(from, to);
      live.push({ argv: `claude --resume ${S2}`, startMs: Date.now() });
    };
    const r = await preview("transcripts");
    expect(await runCleanup(r.planId, deps({ rename: start }, live))).toMatchObject({ moved: 1, skipped: [{ reason: "protected", count: 1 }] });
    expect(await Bun.file(c("projects", "p", `${S2}.jsonl`)).exists()).toBe(true);

    for (const n of ["a", "b"]) put(c("plans", n), 40);
    const r2 = await preview("plans");
    let broken = false;
    const out = await runCleanup(r2.planId, deps({
      rename: async (from, to) => { await rename(from, to); broken = true; },
      liveClaude: async () => { if (broken) throw new Error("ps failed"); return []; },
    }));
    expect(out).toMatchObject({ moved: 1, skipped: [{ reason: "protected", count: 1 }] });
  });

  test("the same inode with another size or mtime is another file, and so is another type", async () => {
    for (const n of ["size", "mtime", "type"]) put(c("plans", n), 40);
    const r = await preview("plans");
    const old = statSync(c("plans", "mtime"));
    writeFileSync(c("plans", "size"), "longer");
    utimesSync(c("plans", "size"), old.atime, old.mtime);
    age(c("plans", "mtime"), 41);
    rmSync(c("plans", "type"));
    mkdirSync(c("plans", "type"));
    age(c("plans", "type"), 40);
    const out = await runCleanup(r.planId, deps());
    expect(out).toMatchObject({ moved: 0, skipped: [{ reason: "changed", count: 3 }] });
  });

  test("an entry replaced, or its folder swapped for a link, between the recheck and its own rename stays", async () => {
    for (const n of ["a", "b"]) put(c("plans", n), 40);
    const r = await preview("plans");
    const replaceB = async (from: string, to: string) => {
      await rename(from, to);
      put(c("plans", "b"), 40, "another file");
    };
    expect(await runCleanup(r.planId, deps({ rename: replaceB }))).toMatchObject({ moved: 1, skipped: [{ reason: "changed", count: 1 }] });
    expect(readFileSync(c("plans", "b"), "utf8")).toBe("another file");

    put(c("plans", "a"), 40);
    const r2 = await preview("plans");
    const outside = join(ctx.home, "outside");
    const swapDir = async (from: string, to: string) => {
      await rename(from, to);
      renameSync(c("plans"), outside); // the very same files, now reached through a link out of the folder
      symlinkSync(outside, c("plans"));
    };
    expect(await runCleanup(r2.planId, deps({ rename: swapDir }))).toMatchObject({ moved: 1, skipped: [{ reason: "outside its folder", count: 1 }] });
    expect(readFileSync(join(outside, "b"), "utf8")).toBe("another file");
  });

  test("an entry Claude Code deletes mid-run (ENOENT at rename) is skipped as gone", async () => {
    for (const n of ["a", "b"]) put(c("plans", n), 40);
    const r = await preview("plans");
    const sweep = async (from: string, to: string) => {
      if (/[\\/]b$/.test(from)) rmSync(from);
      await rename(from, to);
    };
    const out = await runCleanup(r.planId, deps({ rename: sweep }));
    expect(out).toMatchObject({ moved: 1, skipped: [{ reason: "gone", count: 1 }] });
  });

  test("one budget for the whole preview and run: what wasn't checked is left out and never moved", async () => {
    for (const n of ["a", "b"]) put(c("plans", n), 40);
    const cut = await preview("plans", undefined, deps({ budgetMs: 0 }));
    expect(cut).toMatchObject({ count: 0, partialReason: expect.stringContaining("after 0 of 2 entries") });
    const r = await preview("plans");
    expect(r).toMatchObject({ count: 2, partialReason: null });
    const out = await runCleanup(r.planId, deps({ budgetMs: 0 }));
    expect(out).toMatchObject({ moved: 0, skipped: [{ reason: "not checked in time", count: 2 }] });
    expect(await Bun.file(c("plans", "a")).exists()).toBe(true);
  });

  test("a root on another disk than the trash is blocked at preview", async () => {
    process.env.CLAUDE_CONFIG_DIR = "/dev"; // test-only: a different device on macOS and Linux; nothing is read or written there
    const r = await preview("debug-logs");
    expect(r.blocked).toBe("The trash is on another disk than /dev; cleanup isn't possible here.");
    expect(await reason(runCleanup(r.planId, deps()))).toBe("conflict");
  });

  test("another run holding the lock answers 423", async () => {
    put(c("plans", "old"), 40);
    const r = await preview("plans");
    const got = await withFileLock(machineLockPath(), () => reason(runCleanup(r.planId, deps())));
    expect(got).toBe("locked");
  });
});
