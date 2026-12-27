import { beforeEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLAUDE_BIN_ENV } from "../src/claude/claude.bin.ts";
import { OneshotError, type OneshotRun } from "../src/claude/claude.oneshot.ts";
import { readAnswer } from "../src/jobs/job.answer.ts";
import { appendRun, getRun, listRuns } from "../src/jobs/job.ledger.ts";
import { createJob, editJob, finishRun, getJob, removeJob, runJobNow, startRun } from "../src/jobs/job.store.ts";
import type { JobInput } from "../src/jobs/job.validate.ts";
import { lightSettled, stopJobRuns } from "../src/host/job.light.ts";
import { jobTick, type JobTickDeps } from "../src/host/job.tick.ts";
import { formatParts } from "../src/telegram/telegram.format.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const SENTENCE = "setiap pagi cari 5 berita terbaru tentang AI lalu kirim ke telegram";
const ask = (extra: Partial<JobInput> = {}): JobInput => ({
  type: "ask", agent: "", project: "", brief: SENTENCE, title: "Berita AI", deliver: "telegram", needs: ["web"], schedule: { at: "17:05", tz: "Asia/Jakarta" }, ...extra,
});
const DUE = 5;
const answering = (value: unknown, cost = 0.02): OneshotRun => async () => ({ code: 0, stdout: JSON.stringify({ structured_output: value, total_cost_usd: cost }), stderr: "" });
const good = (answer = "lima berita") => answering({ ok: true, answer, reason: "" });

let sessions: Array<{ id: string; pid: number | null; unattended?: boolean }> = [];
let started: Array<Record<string, unknown>> = [];
let sent: string[] = [];
let notes: string[] = [];
let calls: Array<{ argv: string[]; stdin: string; timeoutMs: number }> = [];

beforeEach(async () => {
  stopJobRuns();
  await lightSettled();
  sessions = [];
  started = [];
  sent = [];
  notes = [];
  calls = [];
});

async function tick(min: number, run: OneshotRun, extra: Partial<JobTickDeps> = {}): Promise<void> {
  const registry = {
    list: () => sessions as never[],
    start: async (a: Record<string, unknown>) => {
      started.push(a);
      const rec = { id: `s${started.length}`, pid: 100, unattended: true };
      sessions.push(rec);
      return rec as never;
    },
    send: async (_id: string, text: string) => void started.push({ text }),
    forget: async () => undefined,
    stopWhenQuiet: async () => true,
  };
  await jobTick({
    registry, log: () => undefined, notify: (t) => void notes.push(t), announce: () => undefined, now: () => at(min),
    budgetPaused: () => false, sessionSpendUsd: () => null, language: () => "id",
    ownerText: (text) => { sent.push(text); return "queued"; },
    run: async (argv, o) => { calls.push({ argv, stdin: o.stdin, timeoutMs: o.timeoutMs }); return run(argv, o); },
    ...extra,
  });
}

describe("light run", () => {
  test("web only: sonnet with the two web tools, his sentence unchanged, answer sent once and kept", async () => {
    const j = await createJob(ask(), "owner", T0);
    await tick(DUE, good());
    await lightSettled();
    await tick(DUE + 1, good());
    expect(calls).toHaveLength(1);
    const { argv, stdin, timeoutMs } = calls[0]!;
    expect(argv[argv.indexOf("--model") + 1]).toBe("sonnet");
    expect(argv[argv.indexOf("--tools") + 1]).toBe("WebSearch,WebFetch");
    expect(argv).toContain("--strict-mcp-config");
    expect(argv).not.toContain("--mcp-config");
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe(String(j.caps.usdPerDay));
    expect(timeoutMs).toBe(j.caps.maxRuntimeMin * 60_000);
    for (const part of [SENTENCE, "Asia/Jakarta", "2026", "17:05", '"id"', "4000"]) expect(stdin).toContain(part);
    expect(sent).toEqual(["Berita AI\n\nlima berita"]);
    expect(getRun("r1")).toMatchObject({ status: "ok", sent: "queued", costUsd: 0.02 });
    expect(readAnswer(j.id, "r1")).toBe("lima berita");
    expect(started).toHaveLength(0);
  });

  test("Claude off PATH: the bare default name runs the resolved path, a full path is used unchanged", async () => {
    const saved = process.env[CLAUDE_BIN_ENV];
    const fake = join(tmpdir(), `fake-claude-${process.pid}`);
    writeFileSync(fake, "#!/bin/sh\n", { mode: 0o755 });
    process.env[CLAUDE_BIN_ENV] = fake;
    try {
      const bins = [undefined, "claude", "/opt/own/claude"];
      for (const claudeBin of bins) {
        await createJob(ask(), "owner", T0);
        await tick(DUE, good(), { claudeBin });
        await lightSettled();
      }
      expect(calls.map((c) => c.argv[0])).toEqual([fake, fake, "/opt/own/claude"]);
    } finally {
      if (saved === undefined) delete process.env[CLAUDE_BIN_ENV];
      else process.env[CLAUDE_BIN_ENV] = saved;
      rmSync(fake);
    }
  });

  test("the tick does not wait for it, and it counts toward the runs at once", async () => {
    await createJob(ask(), "owner", T0);
    await createJob(ask(), "owner", T0);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const slow: OneshotRun = async (argv, o) => { await held; return good()(argv, o); };
    await tick(DUE, slow, { maxConcurrent: 1 });
    await tick(DUE + 1, slow, { maxConcurrent: 1 });
    expect(calls).toHaveLength(1);
    const runs = [...listRuns("j1", 5), ...listRuns("j2", 5)];
    release();
    expect(runs.map((r) => r.status)).toEqual(["running"]);
    await lightSettled();
  });

  test("a long answer with * _ < reaches Telegram whole", async () => {
    const answer = `${"a*b _c_ <d> ".repeat(150)}\n\n${"x".repeat(2000)}`.slice(0, 4000);
    await createJob(ask(), "owner", T0);
    await tick(DUE, good(answer));
    await lightSettled();
    expect(sent[0]).toBe(`Berita AI\n\n${answer.trim()}`);
    const shown = formatParts(sent[0]!).map((p) => p.plain).join("");
    expect(shown.replace(/\s/g, "")).toBe(sent[0]!.replace(/\s/g, ""));
  });

  test("not sent: the run stays ok, the answer is kept, the owner is told once", async () => {
    const j = await createJob(ask(), "owner", T0);
    const off = { ownerText: () => "off" as const };
    await tick(DUE, good(), off);
    await lightSettled();
    await tick(DUE + 1, good(), off);
    expect(getRun("r1")).toMatchObject({ status: "ok", sent: "off" });
    expect(readAnswer(j.id, "r1")).toBe("lima berita");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("not sent to Telegram");
  });

  test("ok false fails the run with the reason and its cost, nothing sent", async () => {
    await createJob(ask(), "owner", T0);
    await tick(DUE, answering({ ok: false, answer: "", reason: "tidak ada sumber" }, 0.03));
    await lightSettled();
    expect(getRun("r1")).toMatchObject({ status: "failed", summary: "tidak ada sumber", costUsd: 0.03 });
    expect(sent).toHaveLength(0);
    expect(notes).toHaveLength(1);
  });

  test("time-out and not signed in end the run with a short reason", async () => {
    await createJob(ask(), "owner", T0);
    await tick(DUE, async () => { throw new OneshotError("timed out after 1 ms"); });
    await lightSettled();
    expect(getRun("r1")).toMatchObject({ status: "timeout" });
    await createJob(ask(), "owner", T0);
    await tick(DUE, async () => ({ code: 1, stdout: "", stderr: "Not logged in. Please run /login" }));
    await lightSettled();
    expect(listRuns("j2", 5)[0]).toMatchObject({ status: "failed", summary: "Claude is not signed in" });
  });

  test("a passing connection failure is tried once more, and only once", async () => {
    await createJob(ask(), "owner", T0);
    const down: OneshotRun = async () => ({ code: 1, stdout: "", stderr: "API Error: 529 overloaded_error" });
    for (const min of [DUE, DUE + 10, DUE + 20, DUE + 30]) {
      await tick(min, down);
      await lightSettled();
    }
    expect(listRuns("j1", 10)).toHaveLength(2);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("tried twice");
  });

  test("after a restart the open run closes as failed and is tried once more, never twice at once", async () => {
    const j = await createJob(ask(), "owner", T0);
    await startRun(j.id, "", at(DUE));
    for (const min of [DUE + 1, DUE + 10]) {
      await tick(min, good());
      await lightSettled();
    }
    const runs = listRuns(j.id, 10);
    expect(runs.find((r) => r.id === "r1")).toMatchObject({ status: "failed", summary: "the app was restarted" });
    expect(runs.filter((r) => r.status === "ok")).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test("the host stopping aborts the run and leaves it for the next start", async () => {
    await createJob(ask(), "owner", T0);
    let signal: AbortSignal | undefined;
    await tick(DUE, (_argv, o) => new Promise((_res, rej) => {
      signal = o.signal;
      o.signal!.addEventListener("abort", () => rej(new OneshotError("cancelled")));
    }));
    stopJobRuns();
    await lightSettled();
    expect(signal?.aborted).toBe(true);
    expect(getRun("r1")?.status).toBe("running");
    expect(notes).toHaveLength(0);
  });

  test("a used-up day skips the run and leaves the job on", async () => {
    const j = await createJob(ask({ schedule: { every: 60, tz: "UTC" } }), "owner", T0);
    await tick(60, answering({ ok: true, answer: "a", reason: "" }, j.caps.usdPerDay));
    await lightSettled();
    await tick(120, good());
    await lightSettled();
    expect(calls).toHaveLength(1);
    expect((await getJob(j.id)).status).toBe("active");
    await tick(24 * 60, good());
    await lightSettled();
    expect(calls).toHaveLength(2);
  });
});

describe("changed while it works", () => {
  /** A light run that stays open until its child is killed. */
  const hanging = (signals: AbortSignal[]): OneshotRun => (_argv, o) => new Promise((_res, rej) => {
    signals.push(o.signal!);
    o.signal!.addEventListener("abort", () => rej(new OneshotError("cancelled")));
  });

  test("a deleted job's run is closed, its process stopped, the slot free, nothing sent or told", async () => {
    const j = await createJob(ask(), "owner", T0);
    const signals: AbortSignal[] = [];
    await tick(DUE, hanging(signals));
    await removeJob(j.id, "owner", at(DUE));
    expect(getRun("r1")).toMatchObject({ status: "failed", summary: "The job was deleted." });
    await tick(DUE + 1, hanging(signals));
    await lightSettled();
    expect(signals[0]!.aborted).toBe(true);
    expect(sent).toEqual([]);
    expect(notes).toEqual([]);
  });

  test("two jobs deleted mid-run leave their slots to a third", async () => {
    await createJob(ask(), "owner", T0);
    await createJob(ask(), "owner", T0);
    const signals: AbortSignal[] = [];
    await tick(DUE, hanging(signals), { maxConcurrent: 2 });
    await removeJob("j1", "owner", at(DUE));
    await removeJob("j2", "owner", at(DUE));
    await createJob(ask({ schedule: { at: "17:07", tz: "Asia/Jakarta" } }), "owner", T0);
    await tick(DUE + 3, good(), { maxConcurrent: 2 });
    await lightSettled();
    expect(listRuns("j3", 5)[0]).toMatchObject({ status: "ok" });
    expect(sent).toHaveLength(1);
  });

  test("a run left open by a job deleted before is closed by the tick", async () => {
    const j = await createJob(ask(), "owner", T0);
    await removeJob(j.id, "owner", T0);
    await appendRun({ id: "r9", jobId: j.id, n: 1, managerId: "", startedAt: T0.toISOString(), status: "running" });
    await tick(1, good());
    expect(getRun("r9")).toMatchObject({ status: "failed", summary: "The job was deleted." });
    expect(notes).toEqual([]);
  });

  test("an app-only run is not sent after the job turns to Telegram; the next run is", async () => {
    const j = await createJob(ask({ deliver: "app", schedule: { every: 60, tz: "UTC" } }), "owner", T0);
    await tick(60, good("old"));
    await lightSettled();
    await editJob(j.id, { deliver: "telegram" }, "owner", at(61));
    await tick(62, good("old"));
    expect(sent).toEqual([]);
    await tick(130, good("new"));
    await lightSettled();
    expect(sent).toEqual(["Berita AI\n\nnew"]);
  });

  test("a run without its own delivery is sent only when the job was not changed since it started", async () => {
    for (const n of [1, 2]) {
      const j = await createJob(ask({ project: resolve("/work/a"), needs: ["project"] }), "owner", T0);
      const r = await startRun(j.id, "s1", at(1));
      const { deliver: _gone, ...old } = getRun(r.id)!;
      await appendRun(old);
      if (n === 2) await editJob(j.id, { title: "Lain" }, "owner", at(2));
      await finishRun(r.id, { status: "ok", answer: `answer ${n}` }, "system", at(3));
    }
    await tick(4, good());
    expect(sent).toEqual(["Berita AI\n\nanswer 1"]);
  });
});

describe("drafts", () => {
  const draft = (saved: boolean) => ask({ draft: { missing: [], saved } });

  test("a trial runs once, is sent, and stays a draft", async () => {
    const j = await createJob(draft(false), "owner", T0);
    await runJobNow(j.id, "owner", T0);
    for (const min of [1, 2]) {
      await tick(min, good());
      await lightSettled();
    }
    expect(calls).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(await getJob(j.id)).toMatchObject({ status: "paused", draft: { saved: false } });
  });

  test("a failed trial tells nobody", async () => {
    const j = await createJob(draft(false), "owner", T0);
    await runJobNow(j.id, "owner", T0);
    await tick(1, answering({ ok: false, answer: "", reason: "no" }));
    await lightSettled();
    expect(getRun("r1")?.status).toBe("failed");
    expect(notes).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  test("a saved draft that misses nothing is turned on, asked once a minute, and a throw stays inside the tick", async () => {
    const j = await createJob(draft(true), "owner", T0);
    let asked = 0;
    const missingFor = async () => {
      asked++;
      if (asked === 1) throw new Error("boom");
      return [];
    };
    await tick(1, good(), { missingFor });
    await tick(1, good(), { missingFor });
    expect(asked).toBe(1);
    await tick(2, good(), { missingFor });
    expect(await getJob(j.id)).toMatchObject({ status: "active" });
    expect(notes).toEqual(['"Berita AI" is on now.']);
  });

  test("a saved draft edited while it is checked waits for the next minute", async () => {
    const j = await createJob(draft(true), "owner", T0);
    let asked = 0;
    const missingFor = async () => {
      if (++asked === 1) await editJob(j.id, { title: "Lain" }, "owner", at(1));
      return [];
    };
    await tick(1, good(), { missingFor });
    expect((await getJob(j.id)).status).toBe("paused");
    expect(notes).toEqual([]);
    await tick(2, good(), { missingFor });
    expect((await getJob(j.id)).status).toBe("active");
    expect(notes).toEqual(['"Lain" is on now.']);
  });
});

describe("session run", () => {
  test("needs a project: the unattended session is told to do the sentence itself and report the answer", async () => {
    await createJob(ask({ project: resolve("/work/a"), needs: ["project"] }), "owner", T0);
    await tick(DUE, good());
    expect(calls).toHaveLength(0);
    expect(started[0]).toEqual({ cwd: resolve("/work/a"), separate: true, unattended: true });
    expect(started[1]!.text).toContain(SENTENCE);
    expect(started[1]!.text).toContain("`answer`");
    expect(started[1]!.text).not.toContain("1/");
  });

  test("without a project it runs in Central's folder", async () => {
    await createJob(ask({ needs: ["app"] }), "owner", T0);
    await tick(DUE, good());
    expect(started[0]).toMatchObject({ agent: "central", unattended: true });
    expect(String(started[0]!.cwd).endsWith("central")).toBe(true);
  });
});
