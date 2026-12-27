import { describe, expect, test } from "bun:test";
import { readAnswer } from "../src/jobs/job.answer.ts";
import { createJob, getJob, pauseJob, startRun } from "../src/jobs/job.store.ts";
import { jobTools } from "../src/mcp/mcp.jobs.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const tools = jobTools({ managerId: "m1", project: "/work/a" });
async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await tools.find((t) => t.name === name)!.handler(args);
  return { error: r.isError === true, text: r.content[0]!.text };
}
const mkJob = () => createJob({ type: "schedule", agent: "researcher", project: "/work/a", brief: "go", schedule: { every: 60, tz: "UTC" } }, "owner");

describe("job_report", () => {
  test("an unknown run is an error", async () => {
    expect(await call("job_report", { runId: "r42", status: "ok", summary: "x" })).toMatchObject({ error: true });
    expect((await call("job_report", { runId: "r42", status: "ok", summary: "x" })).text).toMatch(/run r42 not found/);
  });

  test("validates its arguments before touching the store", async () => {
    expect((await call("job_report", { runId: "17", status: "ok", summary: "x" })).text).toMatch(/runId must look like/);
    expect((await call("job_report", { runId: "r1", status: "timeout", summary: "x" })).text).toMatch(/status must be one of: ok, failed/);
    expect((await call("job_report", { runId: "r1", status: "ok", summary: " " })).text).toMatch(/summary is required/);
  });

  test("the second report for a run is rejected", async () => {
    const j = await mkJob();
    const run = await startRun(j.id, "m1");
    const first = await call("job_report", { runId: run.id, status: "ok", summary: "done" });
    expect(first.error).toBe(false);
    expect(JSON.parse(first.text)).toMatchObject({ run: run.id, status: "ok", job: j.id, jobStatus: "active" });
    const second = await call("job_report", { runId: run.id, status: "failed", summary: "again" });
    expect(second).toMatchObject({ error: true });
    expect(second.text).toMatch(/already closed as ok/);
  });

  test("status failed raises the job's failStreak", async () => {
    const j = await mkJob();
    const run = await startRun(j.id, "m1");
    await call("job_report", { runId: run.id, status: "failed", summary: "tests broke" });
    expect(await getJob(j.id)).toMatchObject({ failStreak: 1, lastResult: "tests broke" });
  });
});

test("job_report keeps an ask run's whole result and refuses ok without it", async () => {
  const j = await createJob({ type: "ask", agent: "", project: "/work/a", brief: "do it", title: "Ask job", deliver: "telegram", needs: ["project"], schedule: { every: 60, tz: "UTC" } }, "owner");
  const run = await startRun(j.id, "m1");
  expect((await call("job_report", { runId: run.id, status: "ok", summary: "done" })).text).toMatch(/answer is required/);
  expect((await call("job_report", { runId: run.id, status: "ok", summary: "done", answer: "x".repeat(4001) })).text).toMatch(/at most 4000/);
  expect(await call("job_report", { runId: run.id, status: "ok", summary: "done", answer: "all of it" })).not.toMatchObject({ error: true });
  expect(readAnswer(j.id, run.id)).toBe("all of it");
});

test("job_list shows this project's active and paused jobs only", async () => {
  const a = await mkJob();
  const b = await mkJob();
  await createJob({ type: "schedule", agent: "x", project: "/work/other", brief: "go", schedule: { every: 60, tz: "UTC" } }, "owner");
  await pauseJob(b.id, "owner");
  const rows = JSON.parse((await call("job_list")).text) as Array<{ id: string; status: string }>;
  expect(rows.map((r) => [r.id, r.status]).sort()).toEqual([[a.id, "active"], [b.id, "paused"]]);
});

describe("unattended job runs never push", () => {
  const { ctx, call: workerCall } = useProject();
  const env = (extra: Record<string, string> = {}) => ({ HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project, ...extra });
  const main = (snap = snapshotFor("ask"), extra: Record<string, string> = {}) =>
    decide({ tool_name: "Bash", tool_input: { command: "git push origin main" }, cwd: ctx.project }, snap, nodePolicyFs, env(extra));

  test("an Ask for push is a deny when the host marks the run unattended; attended is unchanged", () => {
    expect(main()).toMatchObject({ decision: "ask", rule: "protect:push" });
    expect(main(snapshotFor("ask"), { CLAUDE_MANAGER_UNATTENDED: "1" })).toMatchObject({ decision: "deny", cap: "push", rule: "unattended:protect:push" });
    expect(main(snapshotFor("ask"), { CLAUDE_MANAGER_UNATTENDED: "0" }).decision).toBe("ask");
  });

  test("a deploy-style publish is covered; an owner's Allow cell and unrelated asks are not touched", () => {
    const unattended = env({ CLAUDE_MANAGER_UNATTENDED: "1" });
    const run = (cmd: string, snap = snapshotFor("ask")) => decide({ tool_name: "Bash", tool_input: { command: cmd }, cwd: ctx.project }, snap, nodePolicyFs, unattended);
    expect(run("npm publish").decision).toBe("deny");
    expect(run("git status").decision).toBe("default");
    expect(run("git push origin main", snapshotFor("ask", { main: { push: "allow" } })).decision).toBe("allow");
  });

  test("a worker's push asked through the manager is denied too, not routed to a manager that is also unattended", () => {
    const snap = snapshotFor("manager", {}, { delegate: { caps: ["push"], maxTtlMin: 60 } });
    const attended = workerCall(snap, "coder", "Bash", { command: "git push" });
    expect(attended.rule).toBe("to-manager:protect:push");
    const r = decide({ agent_id: "a1", agent_type: "coder", tool_name: "Bash", tool_input: { command: "git push" }, cwd: ctx.project }, snap, nodePolicyFs, env({ CLAUDE_MANAGER_UNATTENDED: "1" }));
    expect(r).toMatchObject({ decision: "deny", cap: "push", rule: "unattended:protect:push" });
  });
});
