import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { DataTable } from "../src/web/components/data.table.tsx";
import { HistoryRow, RunResult } from "../src/web/components/job.history.tsx";
import { jobColumns } from "../src/web/components/job.row.tsx";
import { runColumns } from "../src/web/components/job.runs.tsx";
import { JobsFloatList } from "../src/web/components/jobs.float.list.tsx";
import { jobButton, jobOrder, jobSentence, jobsVerdict } from "../src/web/lib/job.sentence.ts";
import { jobTitle, kindLabel, runWhen, statusOf, type JobView } from "../src/web/lib/jobs.client.ts";
import type { JobRunRow } from "../src/server/jobs.types.ts";

// The answer's code loads on its own; a static render shows it only once it is here.
await RunResult.preload();

const NOW = Date.parse("2026-12-02T10:00:00.000Z");
const job = (over: Partial<JobView> = {}): JobView => ({
  id: "j12", type: "ask", agent: "", project: "", brief: "setiap pagi cari 5 berita terbaru tentang AI lalu kirim ke telegram", title: "5 berita AI terbaru",
  deliver: "telegram", needs: ["web"], schedule: { at: "07:00", tz: "UTC" }, caps: { maxRuns: 50, maxRuntimeMin: 10, usdPerDay: 1, failPause: 3 },
  expiresAt: "2026-12-09T10:00:00.000Z", status: "active", runs: 3, failStreak: 0, nextDueAt: "2026-12-03T07:00:00.000Z", createdBy: "owner",
  createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", spentToday: 0.2, waitingForOk: false, ...over,
});
const draft = (saved: boolean, over: Partial<JobView> = {}) =>
  job({ status: "paused", pauseReason: "draft", nextDueAt: undefined, draft: { saved, missing: saved ? ["telegram", "project"] : [] }, ...over });
const table = (rows: JobView[], canWrite = true) =>
  renderToStaticMarkup(createElement(DataTable<JobView>, { label: "Jobs", rows, columns: jobColumns(canWrite, () => {}), rowKey: (j) => j.id, empty: "none" }));
const float = (j: JobView) => renderToStaticMarkup(<JobsFloatList jobs={[j]} lastRun={() => undefined} now={NOW} busy={null} onAct={() => {}} />);
const inIndonesian = (f: () => void) => {
  setCurrentLang("id");
  try {
    f();
  } finally {
    setCurrentLang("en");
  }
};

test("an active ask job shows its title, when, that it has no project, where it goes and Run now; no agent face, limit or expiry", () => {
  inIndonesian(() => {
    const html = table([job()]);
    for (const part of [">5 berita AI terbaru</a>", ">Setiap hari 07.00<", "Tanpa proyek", "ke Telegram Anda", ">Jalankan sekarang<", "data-ask-face"]) expect(html).toContain(part);
    for (const no of ["Jadwal:", "dijeda", "Perpanjang", "dari 50", ">—<"]) expect(html).not.toContain(no);
  });
  expect(table([job({ deliver: "app" })])).toContain("in this app");
  expect(table([job({ needs: ["app"] })])).not.toContain("data-ask-face");
});

test("an untitled ask job is called by its sentence, quoted and clipped", () => {
  expect(jobTitle(job({ title: undefined }))).toBe('"setiap pagi cari 5 berita terbaru tenta…"');
  expect(kindLabel(job())).toBe("Every day at 07:00");
});

test("a saved draft waits: badge, every missing thing in one sentence, no Resume or Run now", () => {
  inIndonesian(() => {
    expect(jobSentence(draft(true), NOW).text).toBe("Menyala sendiri begitu Telegram terhubung dan folder proyeknya ada.");
    expect(statusOf(draft(true))).toMatchObject({ text: "Menunggu", tone: "warning" });
    const html = table([draft(true)]);
    expect(html).toContain("Menunggu");
    for (const no of ["dijeda", "Dijeda", ">Lanjutkan<", ">Jalankan sekarang<", ">Simpan<"]) expect(html).not.toContain(no);
    expect(float(draft(true))).not.toMatch(/Lanjutkan|Jalankan sekarang|dijeda/);
  });
  expect(jobSentence(draft(true, { draft: { saved: true, missing: ["claude"] } }), NOW).text).toBe("Turns on by itself once Claude is signed in.");
  expect(jobSentence(draft(true, { draft: { saved: true, missing: [] } }), NOW).text).toBe("Turns on by itself shortly.");
});

test("a tried draft says it is not saved and offers Save, to the owner only", () => {
  inIndonesian(() => {
    expect(statusOf(draft(false))).toMatchObject({ text: "Belum disimpan", tone: "neutral" });
    expect(jobSentence(draft(false), NOW).text).toBe("Baru dicoba. Simpan supaya berjalan sesuai jadwal.");
    expect(table([draft(false)])).toContain(">Simpan<");
    expect(float(draft(false))).toContain("Simpan");
  });
  expect(jobButton(draft(false), true)).toBe("save");
  expect(jobButton(draft(false), false)).toBe("open");
  expect(jobButton(draft(true), true)).toBe("open");
});

test("a draft is never counted as paused or failed, and a tried one sorts after waiting ones", () => {
  const waiting = draft(true, { id: "j1" });
  const tried = draft(false, { id: "j2" });
  const active = job({ id: "j3" });
  expect(jobOrder([active, tried, waiting]).map((j) => j.id)).toEqual(["j1", "j2", "j3"]);
  expect(jobsVerdict([waiting], false, NOW)).toEqual({ level: "warn", title: "1 job waiting to turn on", line: "1 job" });
  expect(jobsVerdict([waiting, active], false, NOW).line).toBe("2 jobs · 1 waiting to turn on");
});

test("a finished one-time ask job says so, with no Extend; a failed run gives its reason without the job id", () => {
  expect(jobSentence(job({ status: "done" }), NOW).text).toBe("Done. It will not run again.");
  expect(jobSentence(job({ status: "expired" }), NOW).text).toBe("Done. It will not run again.");
  const failed = job({ lastRun: { id: "r1", jobId: "j12", n: 1, managerId: "", startedAt: "2026-12-02T07:00:00.000Z", status: "failed", summary: "no news found" } });
  expect(jobSentence(failed, NOW).text).toStartWith(`Last run failed ${runWhen("2026-12-02T07:00:00.000Z", NOW)}: No news found.`);
});

const answer = `1. Berita <b>satu</b>\n2. https://example.com/a.\n${"panjang ".repeat(500)}`;
const run = (over: Partial<JobRunRow> = {}): JobRunRow => ({ id: "r1", jobId: "j12", n: 1, managerId: "", startedAt: "2026-12-02T07:00:00.000Z", endedAt: "2026-12-02T07:01:00.000Z", status: "ok", summary: "answered", answer: true, text: answer, sent: "queued", ...over });

test("a run's answer is clipped to two lines with Show all and Copy, keeps line breaks, links http and never renders markup", () => {
  const html = renderToStaticMarkup(<ul><HistoryRow j={{ type: "ask" }} r={run()} now={NOW} /></ul>);
  for (const part of ["line-clamp-2", "whitespace-pre-wrap", "[overflow-wrap:anywhere]", ">Show all<", 'aria-label="Copy result"', 'href="https://example.com/a"', "&lt;b&gt;satu&lt;/b&gt;", "Sent to Telegram"]) expect(html).toContain(part);
});

test("not sent is said beside a result that still worked, in the warning tone, in the runs table too", () => {
  inIndonesian(() => {
    const off = renderToStaticMarkup(<ul><HistoryRow j={{ type: "ask" }} r={run({ sent: "off" })} now={NOW} /></ul>);
    expect(off).toContain("berhasil, ");
    expect(off).toContain("Tidak terkirim: Telegram belum terhubung");
    expect(off).toContain("warning");
    const rows = renderToStaticMarkup(createElement(DataTable<JobRunRow>, { label: "Runs", rows: [run({ sent: "refused" })], columns: runColumns, rowKey: (r) => r.id, empty: "none" }));
    for (const part of ["Berhasil", "Tidak terkirim", "Tampilkan semua", 'href="https://example.com/a"']) expect(rows).toContain(part);
    expect(rows).not.toContain("#/sessions/");
  });
});
