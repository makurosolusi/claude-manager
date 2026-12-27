import { beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { jobsCommand } from "../src/commands/job.command.ts";
import { saveConfig } from "../src/config/config.store.ts";
import { checkDrafts, type AskDeps } from "../src/host/job.ask.ts";
import { missingOf, type ReadyProbe } from "../src/jobs/job.ready.ts";
import { createAsk, jobFromSentence, type SayDeps } from "../src/jobs/job.say.ts";
import { listRuns } from "../src/jobs/job.ledger.ts";
import { createJob, finishRun, getJob, getJobOrRemoved, listJobs, runJobNow, startRun } from "../src/jobs/job.store.ts";
import { jobTools } from "../src/mcp/mcp.jobs.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const SENTENCE = "setiap pagi cari 5 berita terbaru tentang AI lalu kirim ke telegram";
const SHOP = resolve("/tmp/cmt-say/shop"), SECRET = resolve("/tmp/cmt-say/rahasia");
const NOW = new Date("2026-12-27T07:00:00Z");
const probe = (over: Partial<ReadyProbe> = {}): ReadyProbe => ({ claude: async () => true, telegram: () => true, folder: (p) => !!p, ...over });
const answer = (over: Record<string, unknown> = {}) => ({ kind: "job", title: "5 berita AI terbaru", schedule: { at: "07:00" }, deliver: "telegram", needs: ["web"], project: "", ...over });

/** A fake claude answering `structured_output`; keeps every prompt it was sent. */
function model(out: unknown = answer()) {
  const sent: string[] = [];
  const run: OneshotRun = async (_argv, o) => {
    sent.push(o.stdin);
    return { code: 0, stdout: JSON.stringify({ structured_output: out, total_cost_usd: 0.001 }), stderr: "" };
  };
  return { run, sent };
}
const deps = (over: SayDeps = {}): SayDeps => ({ folders: [SHOP, SECRET], probe: probe(), run: model().run, now: NOW, tz: "Asia/Jakarta", ...over });
async function add(sentence: unknown, say: SayDeps = deps()) {
  const tool = jobTools({ managerId: "m1", project: SHOP, say }).find((t) => t.name === "job_add")!;
  const r = await tool.handler({ sentence });
  return { error: r.isError === true, text: r.content[0]!.text };
}
const jobs = async () => (await listJobs()).items;

describe("job_add", () => {
  test("saves the owner's sentence as an ask job, by the manager, and names the next run", async () => {
    const r = await add(SENTENCE);
    expect(r.error).toBe(false);
    expect(r.text).toContain("Saved: j1 5 berita AI terbaru");
    expect(r.text).toContain("daily 07:00  (Asia/Jakarta)");
    expect(r.text).toContain("next run  2026-12-28 07:00 Asia/Jakarta");
    expect(r.text).toContain("goes to   your Telegram");
    expect(r.text).toContain("runs in   Central"); // the manager's own project is not added
    expect(await jobs()).toMatchObject([{ type: "ask", brief: SENTENCE, status: "active", project: "", createdBy: "manager:m1" }]);
  });

  test("Telegram not linked: a draft that says so, turned on once by the tick after it is linked", async () => {
    let linked = false;
    const p = probe({ telegram: () => linked });
    const r = await add(SENTENCE, deps({ probe: p }));
    expect(r.text).toContain("Saved as a draft: j1");
    expect(r.text).toContain("missing   Telegram is not linked");
    expect(r.text).toContain("turns on by itself");
    expect((await getJob("j1")).draft).toEqual({ missing: ["telegram"], saved: true });

    const told: string[] = [];
    const d = { notify: (t: string) => void told.push(t), log: () => {}, missingFor: (j) => missingOf(j, p) } as Partial<AskDeps> as AskDeps;
    const tick = (min: number) => checkDrafts(d, new Date(NOW.getTime() + min * 60_000));
    await tick(1);
    expect((await getJob("j1")).status).toBe("paused");
    linked = true;
    await tick(2);
    await tick(3);
    expect(await getJob("j1")).toMatchObject({ status: "active", nextDueAt: "2026-12-28T00:00:00.000Z" });
    expect(told).toEqual(['"5 berita AI terbaru" is on now.']);
  });

  test("an unknown project: a draft that asks for the project", async () => {
    const r = await add("tiap pagi cek proyek toko", deps({ run: model(answer({ deliver: "app", needs: ["project"], project: "toko" })).run }));
    expect(r.text).toContain('the project "toko" was not found');
    expect(r.text).toContain("jobs edit j1 --project");
  });

  test("what can't be done saves nothing and says the nearest thing", async () => {
    const r = await add("kirim whatsapp tiap pagi", deps({ run: model({ kind: "cannot", what: "Belum bisa WhatsApp.", nearest: "tiap pagi kirim ke telegram" }).run }));
    expect(r).toEqual({ error: true, text: 'Nothing was saved. Belum bisa WhatsApp. The nearest thing that works: "tiap pagi kirim ke telegram"' });
    expect(await jobs()).toEqual([]);
  });

  test("empty, spaces, too long or not text: a clear error and no model call", async () => {
    const m = model();
    for (const s of ["", "   ", "x".repeat(2001), undefined]) {
      const r = await add(s, deps({ run: m.run }));
      expect(r.error).toBe(true);
      expect(r.text).toContain("sentence is");
    }
    expect(m.sent).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  test("the same sentence within a minute answers with the first job; later it is a new one", async () => {
    const m = model();
    await add(SENTENCE, deps({ run: m.run }));
    const again = await add(`  ${SENTENCE} `, deps({ run: m.run, now: new Date(NOW.getTime() + 30_000) }));
    expect(again.text).toContain("Already saved a moment ago: j1");
    expect(m.sent).toHaveLength(1);
    await add(SENTENCE, deps({ run: m.run, now: new Date(NOW.getTime() + 61_000) }));
    expect(await jobs()).toHaveLength(2);
  });

  test("the same sentence twice at the same moment makes one job", async () => {
    const both = await Promise.all([jobFromSentence(SENTENCE, "owner", deps()), jobFromSentence(SENTENCE, "owner", deps())]);
    expect(await jobs()).toHaveLength(1);
    expect(both.map((r) => "again" in r && r.again === true).sort()).toEqual([false, true]);
  });

  test.each([
    [true, "Claude could not read this sentence"],
    [false, "Claude is not signed in"],
  ])("a failed model call (signed in: %p) is said in plain words and saves nothing", async (signedIn, words) => {
    const run: OneshotRun = async () => ({ code: 1, stdout: "", stderr: "no connection" });
    const r = await add(SENTENCE, deps({ run, probe: probe({ claude: async () => signedIn }) }));
    expect(r.error).toBe(true);
    expect(r.text).toContain(words);
    expect(await jobs()).toEqual([]);
  });

  test("a private project's name reaches the model only when the sentence holds it", async () => {
    await saveConfig({ ...baseConfig(), privateProjects: [SECRET] });
    const m = model();
    await jobFromSentence(SENTENCE, "owner", deps({ run: m.run }));
    expect(m.sent[0]).toContain('Known project names: ["shop"]');
    await jobFromSentence("tiap pagi cek proyek Rahasia", "owner", deps({ run: m.run }));
    expect(m.sent[1]).toContain('Known project names: ["shop","rahasia"]');
    await jobFromSentence("tiap pagi cek rahasiaku", "owner", deps({ run: m.run }));
    expect(m.sent[2]).toContain('Known project names: ["shop"]');
  });
});

describe("jobs edit of an ask job", () => {
  const mk = (schedule: { at: string; days?: number[] }) => createJob({ type: "ask", agent: "", project: "", brief: SENTENCE, title: "Berita AI", deliver: "app", needs: ["web"], schedule: { ...schedule, tz: "UTC" } }, "owner");
  beforeEach(() => void (process.exitCode = 0));

  test("--at keeps it an ask job with the same sentence and days", async () => {
    await mk({ at: "07:00", days: [1, 2] });
    await jobsCommand.run(["edit", "j1", "--at", "08:00"]);
    expect(await getJob("j1")).toMatchObject({ type: "ask", brief: SENTENCE, schedule: { at: "08:00", days: [1, 2], tz: "UTC" } });
    await jobsCommand.run(["edit", "j1", "--every", "60m"]);
    expect(await getJob("j1")).toMatchObject({ type: "ask", schedule: { every: 60, tz: "UTC" } });
  });

  test("--loop is refused", async () => {
    await mk({ at: "07:00" });
    await expect(jobsCommand.run(["edit", "j1", "--loop"])).rejects.toThrow("it has no loop");
    expect((await getJob("j1")).type).toBe("ask");
  });
});

describe("jobs ask", () => {
  test("an empty sentence and a stray flag are refused with nothing saved", async () => {
    await expect(jobsCommand.run(["ask", "  "])).rejects.toThrow("sentence is required");
    await expect(jobsCommand.run(["ask", SENTENCE, "--every", "1h"])).rejects.toThrow("--every");
    expect(await jobs()).toEqual([]);
  });

  test("a sentence already saved is printed as lines, or as data with --json", async () => {
    await createJob({ type: "ask", agent: "", project: "", brief: SENTENCE, title: "Berita AI", deliver: "app", needs: ["web"], schedule: { at: "07:00", tz: "UTC" } }, "owner");
    const out: string[] = [];
    const log = console.log;
    console.log = (s: string) => void out.push(s);
    try {
      expect(await jobsCommand.run(["ask", SENTENCE])).toBe(0);
      expect(await jobsCommand.run(["ask", SENTENCE, "--json"])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(out[0]).toContain("Already saved a moment ago: j1 Berita AI");
    expect(JSON.parse(out[1]!)).toMatchObject({ job: { id: "j1", type: "ask" }, again: true });
  });
});

describe("an owner's older trials of the same sentence", () => {
  const ask = (brief = SENTENCE, trial = true, by = "owner", p = probe()) =>
    createAsk({ type: "ask", agent: "", project: "", brief, title: "Berita AI", deliver: "telegram", needs: [], schedule: { at: "07:00", tz: "UTC" } }, by, p, trial, NOW);
  const tried = async (brief?: string) => {
    const j = await ask(brief);
    await runJobNow(j.id, "owner", NOW);
    const run = await startRun(j.id, "m1", NOW);
    await finishRun(run.id, { status: "ok", summary: "done" }, "system", NOW);
    return j.id;
  };
  const listed = async () => (await jobs()).map((j) => j.id).sort();

  test("tried again after its run ended: only the new one is listed, the old run stays readable", async () => {
    const old = await tried();
    const next = await ask();
    expect(await listed()).toEqual([next.id]);
    expect((await getJobOrRemoved(old)).status).toBe("deleted");
    expect(listRuns(old, 10)).toMatchObject([{ status: "ok", summary: "done" }]);
  });

  test("other casing and spacing is the same sentence", async () => {
    await tried("cari berita AI");
    const next = await ask("  Cari \n  BERITA   ai ");
    expect(await listed()).toEqual([next.id]);
  });

  test("a trial that runs or waits to start stays", async () => {
    const running = await ask();
    await runJobNow(running.id, "owner", NOW);
    await startRun(running.id, "m1", NOW);
    const waiting = await ask();
    await runJobNow(waiting.id, "owner", NOW);
    const next = await ask();
    expect(await listed()).toEqual([running.id, waiting.id, next.id].sort());
  });

  test("a saved job, a saved draft and another sentence are untouched", async () => {
    const saved = await ask(SENTENCE, false);
    const draft = await ask(SENTENCE, false, "owner", probe({ telegram: () => false }));
    expect(draft.draft?.saved).toBe(true);
    const other = await tried("another sentence");
    const next = await ask();
    expect(await listed()).toEqual([saved.id, draft.id, other, next.id].sort());
    expect(await getJob(saved.id)).toEqual(saved);
    expect(await getJob(draft.id)).toEqual(draft);
  });

  test("saved directly: the saved job exists and the old trial is gone", async () => {
    await tried();
    const saved = await ask(SENTENCE, false);
    expect(await jobs()).toMatchObject([{ id: saved.id, status: "active" }]);
  });

  test("a manager's job leaves the owner's trials", async () => {
    const old = await tried();
    const theirs = await ask(SENTENCE, false, "manager:m1");
    expect(await listed()).toEqual([old, theirs.id].sort());
  });
});

describe("jobs ask in a scheduled run", () => {
  test("saves nothing, reads nothing and says why", async () => {
    process.env.CLAUDE_MANAGER_UNATTENDED = "1";
    try {
      await expect(jobsCommand.run(["ask", SENTENCE])).rejects.toMatchObject({ exitCode: 1, message: expect.stringContaining("a scheduled run can't make or change schedules") });
    } finally {
      delete process.env.CLAUDE_MANAGER_UNATTENDED;
    }
    expect(await jobs()).toEqual([]);
  });
});
