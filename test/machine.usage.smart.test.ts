import { Database } from "bun:sqlite";
import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { previewCleanup } from "../src/machine/cleanup.service.ts";
import { RETRY_MS, STALE_MS, usageJob } from "../src/machine/usage.job.ts";
import { sessionLookup } from "../src/server/storage.sessions.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const DAY = 86_400_000;
const EMPTY_SCAN = { rows: [], projects: [], partialReason: null };

function put(path: string, ageDays: number, bytes = 5000): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "x".repeat(bytes));
  const t = new Date(Date.now() - ageDays * DAY);
  utimesSync(path, t, t);
}

function saved(scannedAt: string): void {
  const row = { id: "plans", group: "claude", label: "Plans", path_display: "~/.claude/plans", bytes: 7, files: 1, partial: false, cleanup: "plans", note: null };
  mkdirSync(join(ctx.app, "machine"), { recursive: true });
  writeFileSync(join(ctx.app, "machine", "usage.json"), JSON.stringify({ status: "idle", scannedAt, tookMs: 1, rows: [row], projects: [], totalBytes: 7, error: null, partialReason: null }));
}

afterEach(() => {
  setSystemTime();
  usageJob.reset();
});

describe("clean-up figures of a scan", () => {
  const fixture = () => {
    put(join(ctx.claude, "paste-cache", "old-a.txt"), 90);
    put(join(ctx.claude, "paste-cache", "old-b.txt"), 90);
    put(join(ctx.claude, "paste-cache", "new.txt"), 0);
    put(join(ctx.claude, "debug", "d.txt"), 3);
  };

  test("are what the preview would move", async () => {
    fixture();
    usageJob.reset();
    usageJob.start(() => []);
    await usageJob.idle();
    const rows = usageJob.view().rows;
    for (const item of ["paste-cache", "debug-logs", "plans"] as const) {
      const p = await previewCleanup(item, undefined, { projects: () => [] });
      expect(rows.find((r) => r.id === item)).toMatchObject({ reclaimBytes: p.bytes, reclaimCount: p.count });
    }
    expect(rows.find((r) => r.id === "paste-cache")!.reclaimCount).toBe(2);
    expect(rows.find((r) => r.id === "history")).toMatchObject({ reclaimBytes: null, reclaimCount: null });
  });

  test("are unknown without the project list, or when it can't be read", async () => {
    fixture();
    for (const projects of [undefined, () => { throw new Error("db closed"); }]) {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        usageJob.reset();
        usageJob.start(projects);
        await usageJob.idle();
        expect(usageJob.view().rows.every((r) => r.reclaimBytes === null && r.reclaimCount === null)).toBe(true);
      } finally {
        warn.mockRestore();
      }
    }
  });
});

describe("a rescan nobody has to ask for", () => {
  test("numbers older than 6 h stay visible while they are measured again", async () => {
    saved(new Date(Date.now() - STALE_MS - 60_000).toISOString());
    let scans = 0;
    usageJob.reset({ scan: async () => (scans++, EMPTY_SCAN) });
    const v = usageJob.view();
    expect(v.status).toBe("scanning");
    expect(v.rows[0]).toMatchObject({ bytes: 7, reclaimBytes: null, reclaimCount: null });
    await usageJob.idle();
    expect(usageJob.view().status).toBe("idle");
    expect(scans).toBe(1);
  });

  test("a recent scan is not repeated", () => {
    saved(new Date(Date.now() - STALE_MS + 60_000).toISOString());
    usageJob.reset({ scan: async () => EMPTY_SCAN });
    expect(usageJob.view().status).toBe("idle");
  });

  test("a failed scan is not retried for 10 minutes", async () => {
    saved(new Date(Date.now() - STALE_MS - 60_000).toISOString());
    let scans = 0;
    usageJob.reset({ scan: async () => { scans++; throw new Error("disk hung"); } });
    usageJob.view();
    await usageJob.idle();
    expect(usageJob.view()).toMatchObject({ status: "error", totalBytes: 7 });
    expect(scans).toBe(1);
    setSystemTime(new Date(Date.now() + RETRY_MS + 1000));
    expect(usageJob.view().status).toBe("scanning");
    await usageJob.idle();
    expect(scans).toBe(2);
  });
});

describe("chat names on pictures", () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE sessions (id TEXT PRIMARY KEY, project_cwd TEXT, title TEXT, main_agent TEXT)");
  db.run("CREATE TABLE prompts (uuid TEXT PRIMARY KEY, session_id TEXT, agent_id TEXT, ts TEXT, text TEXT)");
  const chat = (id: string, title: string | null, prompt: string) => {
    db.run("INSERT INTO sessions VALUES (?, '/p', ?, NULL)", [id, title]);
    db.run("INSERT INTO prompts VALUES (?, ?, NULL, '1', ?)", [id, id, prompt]);
  };
  chat("cmd", null, "<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>");
  chat("skill", null, "<command-message>review</command-message>\n<command-name>/review</command-name>");
  chat("tags", "<b>Fix</b> the   login", "x");
  chat("run", null, "old first words");

  test("a command replay reads as the command, markup is dropped, and a running chat has its manager's name", () => {
    const found = sessionLookup(db, () => new Map([["run", { id: "m1", title: "Login page" }]]))(["cmd", "skill", "tags", "run"]);
    expect([...found].map(([id, i]) => [id, i.title]).sort()).toEqual([["cmd", "/compact"], ["run", "Login page"], ["skill", "/review"], ["tags", "Fix the login"]]);
    expect(found.get("run")!.managerId).toBe("m1");
  });
});
