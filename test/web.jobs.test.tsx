import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DataTable } from "../src/web/components/data.table.tsx";
import { jobColumns } from "../src/web/components/job.row.tsx";
import { noRuns, runColumns } from "../src/web/components/job.runs.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { fmtNext, runNowDone, runSummary, runTook,spendText, statusOf, type JobRun, type JobView } from "../src/web/lib/jobs.client.ts";
import { JOB_REASON, timedOutReason } from "../src/jobs/job.reasons.ts";
import { noJobs } from "../src/web/pages/jobs.page.tsx";
import { JobList } from "../src/web/components/project.detail.sections.tsx";
import { ServiceOffStrip } from "../src/web/components/job.row.tsx";
import { closeManagersSocket, subscribeInbox } from "../src/web/lib/use.managers.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { installTinyDom } from "./tiny.dom.helpers.ts";

const NOW = Date.parse("2026-12-02T10:00:00.000Z");
const job = (over: Partial<JobView> = {}): JobView => ({
  id: "j1", type: "schedule", agent: "researcher", project: "/work/acme/app", brief: "summarise issues", schedule: { at: "09:00", days: [1, 2, 3, 4, 5], tz: "UTC" },
  caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, expiresAt: "2026-12-09T10:00:00.000Z", status: "active", runs: 3, failStreak: 0,
  nextDueAt: "2026-12-02T13:00:00.000Z", createdBy: "owner", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", spentToday: 0.4, waitingForOk: false, ...over,
});
const table = (rows: JobView[], canWrite = true) =>
  renderToStaticMarkup(createElement(DataTable<JobView>, { label: "Jobs", rows, columns: jobColumns(canWrite, () => {}), rowKey: (j) => j.id, empty: noJobs() }));

test("a project's job list names a job as a title, like the other job lists", () => {
  expect(renderToStaticMarkup(createElement(JobList, { jobs: [job()] }))).toContain(">Researcher</span>");
});

test("an Indonesian owner reads the table,the empty list and the run history in Indonesian", () => {
  setCurrentLang("id");
  try {
    const html = table([job({ status: "paused", pauseReason: "owner", waitingForOk: true })]);
    for (const h of ["Tugas terjadwal", "Menunggu persetujuan Anda.", "hari ini", ">Lanjutkan<", "Riwayat"]) expect(html).toContain(h);
    expect(table([])).toContain("Belum ada tugas terjadwal");
    expect(runColumns.map((c) => c.header)).toEqual(["Kali jalan", "Hasil", "Mulai", "Lama", "Biaya", "Ringkasan", "Sesi"]);
  } finally {
    setCurrentLang("en");
  }
});

test("the host's own failure reasons are translated; other text stays as written", () => {
  const said = (summary: string, status: JobRun["status"] = "failed") =>
    runSummary({ type: "ask" }, { id: "r1", jobId: "j1", n: 1, managerId: "", startedAt: "2026-12-02T08:00:00.000Z", status, summary });
  const cases: [string, string, string][] = [
    [JOB_REASON.signin, "Claude is not signed in", "Claude belum masuk ke akun"],
    [JOB_REASON.limit, "The Claude usage limit is reached", "Batas pemakaian Claude sudah tercapai"],
    [JOB_REASON.connection, "The connection to Claude failed", "Sambungan ke Claude gagal"],
    [JOB_REASON.noAnswer, "No answer came back", "Tidak ada jawaban yang kembali"],
    [timedOutReason(5), "No result within 5 min", "Belum ada hasil dalam 5 menit"],
    [timedOutReason(30), "No result within 30 min", "Belum ada hasil dalam 30 menit"],
    ["tidak ada sumber", "Tidak ada sumber", "Tidak ada sumber"],
    ["Claude is not signed in here", "Claude is not signed in here", "Claude is not signed in here"],
  ];
  for (const [stored, en] of cases) expect(said(stored)).toBe(en);
  setCurrentLang("id");
  try {
    for (const [stored, , id] of cases) expect(said(stored)).toBe(id);
    expect(said(JOB_REASON.noAnswer, "ok")).toBe("No answer came back");
    expect(said("")).toBe("Tidak ada ringkasan");
  } finally {
    setCurrentLang("en");
  }
});

test("status chips say what the job is doing, and why it is paused", () => {
  expect(statusOf(job())).toEqual({ text: "Active", tone: "success" });
  expect(statusOf(job({ status: "paused", pauseReason: "owner" }))).toEqual({ text: "paused", tone: "neutral" });
  expect(statusOf(job({ status: "paused", pauseReason: "errors" }))).toEqual({ text: "paused: errors", tone: "danger" });
  expect(statusOf(job({ status: "paused", pauseReason: "budget" })).text).toBe("paused: budget");
  expect(statusOf(job({ status: "paused", pauseReason: "manager-missing" })).text).toBe("paused: no manager");
  expect(statusOf(job({ status: "done" })).text).toBe("Done");
  expect(statusOf(job({ status: "expired" })).text).toBe("Expired");
  expect(statusOf(job({ status: "paused", pauseReason: "owner", waitingForOk: true, createdBy: "manager:abc" }))).toEqual({ text: "Waiting for your OK", tone: "warning" });
});

test("a row shows the agent, type and schedule, project, its sentence, the last result on hover and spend against the cap", () => {
  const html = table([job({ lastResult: "3 new issues" }), job({ id: "j2", status: "paused", pauseReason: "errors", failStreak: 2, type: "loop", schedule: undefined, loop: { checkCmd: "bun test", gapMin: 5 }, nextDueAt: undefined })]);
  expect(html).toContain("researcher");
  expect(html).toContain("Schedule: Working days at 09:00");
  expect(html).toContain("Loop until `bun test` passes, gap 5m");
  expect(html).toContain("acme/app");
  expect(html).toContain("3 new issues");
  expect(html).toContain("Spent today $0.40, limit $1");
  expect(html).toContain("Paused after 2 failures in a row.");
  expect(html).toContain("data-avatar"); // the agent's face
});

test("a manager's new job says Waiting for your OK with a Resume button for the owner, none for a reader", () => {
  const waiting = job({ status: "paused", pauseReason: "owner", waitingForOk: true, createdBy: "manager:abc" });
  expect(table([waiting])).toMatch(/Waiting for your OK[\s\S]*>Resume</);
  expect(table([waiting], false)).toContain("Waiting for your OK");
  expect(table([waiting], false)).not.toMatch(/>Resume</);
});

test("a row has History only when it ran, and a visible Run now or Send now for the owner, none for a reader", () => {
  const ran: JobRun = { id: "r1", jobId: "j1", n: 1, managerId: "", startedAt: "2026-12-02T09:00:00.000Z", endedAt: "2026-12-02T09:00:00.000Z", status: "ok", summary: "sent to Telegram" };
  const html = table([job({ lastRun: ran }), job({ id: "j2", type: "telegram", agent: "", brief: "ini test job", runs: 0 })]);
  expect(html).toContain("Last run worked, ");
  expect(html).toContain("Has not run yet.");
  expect(html.match(/>History</g)).toHaveLength(1);
  expect(html).toContain('aria-label="Run now: Researcher"');
  expect(html).toContain('aria-label="Send now: &quot;ini test job&quot;"');
  expect(table([job()], false)).not.toContain("Run now: Researcher");
});

test("a role's name starts with a capital, the owner's own words stay as typed, and Run now says the name, not the id", () => {
  const typed = job({ type: "telegram", agent: "", brief: "ini test job" });
  expect(table([job()])).toContain(">Researcher</a>");
  expect(table([typed])).toContain(">&quot;ini test job&quot;</a>");
  expect(runNowDone({ job: job(), ran: true })).toBe("Researcher started; its result shows in History.");
  expect(runNowDone({ job: job(), ran: false })).toBe("Researcher runs within a minute.");
  expect(runNowDone({ job: typed, ran: false })).toBe('"ini test job" sends within a minute.');
});

test("the lines under a name are indented past the face", () => {
  expect(table([job()])).toMatch(/data-under-name="true" class="[^"]*pl-9/);
});

test("below sm a row is a stacked card: the actions column hides, and its button and menu show in the Job cell", () => {
  const html = table([job()]);
  expect(html).toMatch(/<th[^>]*max-sm:hidden[^>]*><span class="sr-only">Actions</);
  const cell = /<td[^>]*min-w-44[^>]*>([\s\S]*?)<\/td>/.exec(html)?.[1] ?? "";
  expect(cell).toMatch(/class="sm:hidden">[\s\S]*aria-label="Run now: Researcher"/);
  expect(cell).toContain('aria-label="More actions for Researcher"');
});

test("the row menu has a 44px tap target on phones", () => {
  expect(table([job()])).toContain("max-sm:size-11");
});

/** Leaves the shared inbox as one read of a server that answers this way would. */
const inboxAnswers = async (body: unknown, status = 200) => {
  const realFetch = globalThis.fetch;
  const restore = installTinyDom();
  globalThis.fetch = (async () => Response.json(body, { status })) as unknown as typeof fetch;
  try {
    const off = subscribeInbox({ you: null, on: () => () => {} } as unknown as ManagersSocket, () => {});
    await Bun.sleep(20);
    off();
  } finally {
    globalThis.fetch = realFetch;
    restore();
  }
};

test("service off: the row waits, the strip offers Start (none for a reader); back on, the time returns and the strip goes", async () => {
  const strip = (canStart: boolean) => renderToStaticMarkup(createElement(ServiceOffStrip, { canStart, onStarted: () => {} }));
  try {
    await inboxAnswers({ error: "down", action: "start-host" }, 503);
    expect(table([job()])).toContain("Waits: the background service is off.");
    expect(table([job()])).not.toContain("Runs in ");
    expect(strip(true)).toContain("Schedules do not run while the background service is off.");
    expect(strip(true)).toMatch(/>Start<\/button>/);
    expect(strip(false)).not.toContain("<button");
    await inboxAnswers({ items: [], requests: [] });
    expect(table([job()])).not.toContain("background service is off");
    expect(table([job()])).toContain("Runs ");
    expect(strip(true)).toBe("");
  } finally {
    closeManagersSocket();
  }
});

test("empty state says what jobs are for", () => {
  expect(table([])).toContain("No jobs. Schedule an agent");
});

test("next run reads relative; spend text shows the cap", () => {
  expect(fmtNext("2026-12-02T10:30:00.000Z", NOW)).toBe("in 30m");
  expect(fmtNext("2026-12-02T15:00:00.000Z", NOW)).toBe("in 5h");
  expect(fmtNext("2026-12-04T10:00:00.000Z", NOW)).toBe("in 2d");
  expect(fmtNext("2026-12-02T09:00:00.000Z", NOW)).toBe("due");
  expect(fmtNext(undefined, NOW)).toBe("—");
  expect(spendText({ spentToday: 0, caps: { maxRuns: 1, maxRuntimeMin: 1, usdPerDay: 2.5, failPause: 1 } })).toBe("$0.00, limit $2.5");
});

test("the run history shows status, duration, cost, summary and the session link", () => {
  const run = (over: Partial<JobRun>): JobRun => ({ id: "r1", jobId: "j1", n: 1, managerId: "m-1", startedAt: "2026-12-02T09:00:00.000Z", endedAt: "2026-12-02T09:12:00.000Z", status: "ok", summary: "all green", costUsd: 0.31, ...over });
  const html = renderToStaticMarkup(createElement(DataTable<JobRun>, { label: "Runs", rows: [run({}), run({ id: "r2", n: 2, status: "timeout", endedAt: undefined, summary: undefined, costUsd: undefined, managerId: "" })], columns: runColumns, rowKey: (r) => r.id, empty: noRuns() }));
  for (const t of ["OK", "Timed out", "all green", "$0.31", "12m", 'href="#/sessions/m-1"']) expect(html).toContain(t);
  expect(runTook({ ...run({}), status: "running", endedAt: undefined })).toBe("running");
  expect(renderToStaticMarkup(createElement(DataTable<JobRun>, { label: "Runs", rows: [], columns: runColumns, rowKey: (r) => r.id, empty: noRuns() }))).toContain("No runs yet");
});
