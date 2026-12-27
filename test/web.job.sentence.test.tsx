import { afterAll, expect, test } from "bun:test";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { jobButton, jobOrder, jobPageButton, jobSentence, jobsVerdict, undoRestores } from "../src/web/lib/job.sentence.ts";
import { fmtRelative, runWhen, type JobRun, type JobView } from "../src/web/lib/jobs.client.ts";
import { DataTable } from "../src/web/components/data.table.tsx";
import { jobColumns, jobRowClass, type JobMark } from "../src/web/components/job.row.tsx";

afterAll(closeManagersSocket); // a row asks the shared inbox whether the service is off

const NOW =Date.parse("2026-12-02T10:00:00.000Z");
const STARTED = "2026-12-02T08:00:00.000Z";
const job = (over: Partial<JobView> = {}): JobView => ({
  id: "j1", type: "schedule", agent: "researcher", project: "/work/acme/app", brief: "summarise issues", schedule: { at: "13:00", tz: "UTC" },
  caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, expiresAt: "2026-12-09T10:00:00.000Z", status: "active", runs: 0, failStreak: 0,
  nextDueAt: "2026-12-02T13:00:00.000Z", createdBy: "owner", createdAt: STARTED, updatedAt: STARTED, spentToday: 0, waitingForOk: false, ...over,
});
const run = (over: Partial<JobRun> = {}): JobRun => ({ id: "r1", jobId: "j1", n: 1, managerId: "", startedAt: STARTED, endedAt: STARTED, status: "ok", ...over });
const paused = (over: Partial<JobView> = {}) => job({ status: "paused", pauseReason: "owner", nextDueAt: undefined, ...over });
const loop = { schedule: undefined, loop: { checkCmd: "bun test", gapMin: 5 } };

const inLang = <T,>(lang: "en" | "id", f: () => T): T => {
  setCurrentLang(lang);
  try {
    return f();
  } finally {
    setCurrentLang("en");
  }
};

const CASES: [string, JobView, (ago: string, at: string) => string, (ago: string, at: string) => string][] = [
  ["waiting", paused({ waitingForOk: true }), () => "Waiting for your OK.", () => "Menunggu persetujuan Anda."],
  ["done", job({ status: "done" }), () => "Done. It will not run again.", () => "Selesai. Tidak akan jalan lagi."],
  ["expired", job({ status: "expired" }), () => "Expired. Extend it to use it again.", () => "Kedaluwarsa. Perpanjang untuk memakainya lagi."],
  ["paused, schedule", paused(), () => "Paused. Resume it and it runs next in 3h.", () => "Dijeda. Jika dilanjutkan, jalan berikutnya 3 jam lagi."],
  ["paused, loop", paused(loop), () => "Paused. Resume it and it runs right away.", () => "Dijeda. Jika dilanjutkan, langsung jalan."],
  ["paused, errors", paused({ pauseReason: "errors", failStreak: 2, lastRun: run({ status: "failed", summary: "no network." }) }),
    (_, at) => `Paused after 2 failures in a row. Last run failed ${at}: No network.`, (_, at) => `Dijeda setelah 2 kali gagal berturut-turut. Terakhir gagal ${at}: No network.`],
  ["paused, budget", paused({ pauseReason: "budget" }), () => "Paused: its spending limit was reached.", () => "Dijeda: batas biayanya tercapai."],
  ["paused, no manager", paused({ pauseReason: "manager-missing" }), () => "Paused: no manager to run it.", () => "Dijeda: tidak ada manager untuk menjalankannya."],
  ["running", job({ lastRun: run({ status: "running" }) }), (_, at) => `Working now, since ${at}.`, (_, at) => `Sedang berjalan sejak ${at}.`],
  ["never ran", job(), () => "Runs in 3h. Has not run yet.", () => "Jalan 3 jam lagi. Belum pernah jalan."],
  ["worked", job({ lastRun: run() }), (ago) => `Runs in 3h. Last run worked, ${ago}.`, (ago) => `Jalan 3 jam lagi. Terakhir berhasil, ${ago}.`],
  ["skipped", job({ lastRun: run({ status: "skipped" }) }), (ago) => `Runs in 3h. Last run was skipped, ${ago}.`, (ago) => `Jalan 3 jam lagi. Terakhir dilewati, ${ago}.`],
  ["failed, no reason", job({ lastRun: run({ status: "failed" }) }), (_, at) => `Last run failed ${at}. Runs in 3h.`, (_, at) => `Terakhir gagal ${at}. Jalan 3 jam lagi.`],
  ["timed out", job({ lastRun: run({ status: "timeout" }) }), (_, at) => `Last run timed out ${at}. Runs in 3h.`, (_, at) => `Terakhir kehabisan waktu ${at}. Jalan 3 jam lagi.`],
  ["due", job({ nextDueAt: STARTED }), () => "Due now. Has not run yet.", () => "Waktunya jalan sekarang. Belum pernah jalan."],
  ["no next", job({ nextDueAt: undefined }), () => "No next run set. Has not run yet.", () => "Jalan berikutnya belum ditentukan. Belum pernah jalan."],
];

test.each(CASES)("sentence: %s, in both languages", (_, j, en, id) => {
  for (const [lang, want] of [["en", en], ["id", id]] as const) {
    inLang(lang, () => expect(jobSentence(j, NOW).text).toBe(want(fmtRelative(STARTED, NOW), runWhen(STARTED, NOW))));
  }
});

const failing = job({ id: "failing", lastRun: run({ status: "failed" }) });
const waiting = paused({ id: "waiting", waitingForOk: true });
const running = job({ id: "running", lastRun: run({ status: "running" }) });
const later = job({ id: "later", nextDueAt: "2026-12-02T15:00:00.000Z" });
const soon = job({ id: "soon", nextDueAt: "2026-12-02T11:00:00.000Z" });
const held = paused({ id: "held" });
const done = job({ id: "done", status: "done" });

test("order: failed, waiting, running, next due, paused, done", () => {
  expect(jobOrder([done, held, later, running, soon, waiting, failing]).map((j) => j.id)).toEqual(["failing", "waiting", "running", "soon", "later", "held", "done"]);
});

test("one button per state; a reader only opens", () => {
  expect(jobButton(job(), true)).toBe("run");
  expect(jobButton(held, true)).toBe("resume");
  expect(jobButton(waiting, true)).toBe("resume");
  for (const j of [failing, job({ lastRun: run({ status: "timeout" }) })]) expect(jobButton(j, true)).toBe("again");
  for (const j of [paused({ pauseReason: "errors", lastRun: run({ status: "failed" }) }), running, done, job({ status: "expired" })]) expect(jobButton(j, true)).toBe("open");
  for (const j of [job(), held, waiting, failing, draft(["telegram"]), draft(["claude"]), draft([], false)]) expect(jobButton(j, false)).toBe("open");
});

type Missing = NonNullable<JobView["draft"]>["missing"];
const draft = (missing: Missing, saved = true) => paused({ id: "draft", pauseReason: "draft", draft: { missing, saved } });

test("a waiting draft's button does the one thing it misses; a project, several or nothing missing only opens", () => {
  expect(jobButton(draft(["telegram"]), true)).toBe("telegram");
  expect(jobButton(draft(["claude"]), true)).toBe("signin");
  for (const missing of [["project"], ["claude", "telegram"], []] as Missing[]) expect(jobButton(draft(missing), true)).toBe("open");
});

test("the job's own page never offers Open: the next step, or nothing for a finished job and a reader", () => {
  const kinds = [draft([], false), draft(["telegram"]), draft(["project"]), failing, paused({ pauseReason: "errors" }), running, job({ status: "expired" }), done].map((j) => jobPageButton(j, true));
  expect(kinds).toEqual(["save", "telegram", "edit", "again", "resume", "edit", "extend", null]);
  expect(jobPageButton(failing, false)).toBeNull();
});

test("the row draws those buttons in the owner's language, on one line with the menu, and never an id", () => {
  inLang("id", () => {
    const link = table([draft(["telegram"])]);
    expect(link).toMatch(/<a href="#\/settings[^"]*telegram[^"]*" aria-label="Hubungkan Telegram: Researcher"/);
    expect(table([draft(["claude"])])).toContain(">Masuk</button>");
    const again = table([failing]);
    expect(again).toContain('aria-label="Coba lagi: Researcher"');
    expect(again).toContain("Biaya hari ini $0,00, batas $1");
    expect(again).not.toContain('title="failing"');
    expect(again).not.toMatch(/flex-wrap[^"]*justify-end/);
    const reader = table([draft(["telegram"]), { ...failing, id: "f2" }], false);
    expect(reader).not.toMatch(/Hubungkan Telegram|Coba lagi/);
    expect(reader.match(/>Buka</g)).toHaveLength(4); // each row draws its button twice: wide and phone
  });
});

test("the job just saved: the whole row is green, says New or Changed, and keeps the badge's place when the mark goes", () => {
  const drawn = (mark: JobMark) => renderToStaticMarkup(createElement(DataTable<JobView>, { label: "Jobs", rows: [job(), soon], columns: jobColumns(true, () => {}, mark), rowKey: (j) => j.id, rowClass: jobRowClass(mark), empty: "" }));
  const fresh = drawn({ id: "j1", how: "new", on: true });
  expect(fresh.match(/<tr[^>]*bg-tone-success-bg/g)).toHaveLength(1);
  expect(fresh).toMatch(/data-mark="true" class="inline-flex">.*?New</);
  const gone = drawn({ id: "j1", how: "changed", on: false });
  expect(gone).not.toMatch(/<tr[^>]*bg-tone-success-bg/);
  expect(gone).toMatch(/data-mark="true" class="inline-flex invisible">.*?Changed</);
});

test("verdict: a waiting draft is named beside a next run, a failure and a run in progress", () => {
  const wait = draft(["telegram"]);
  expect(jobsVerdict([soon, wait], false, NOW)).toEqual({ level: "warn", title: `Next: Researcher, ${runWhen(soon.nextDueAt!, NOW)}`, line: "2 jobs · 1 waiting to turn on" });
  expect(jobsVerdict([failing, wait], false, NOW)).toMatchObject({ level: "bad", line: expect.stringContaining(" · 1 waiting to turn on") });
  expect(jobsVerdict([running, wait], false, NOW)).toMatchObject({ level: "warn", line: expect.stringContaining("1 waiting to turn on") });
  inLang("id", () => expect(jobsVerdict([soon, wait], false, NOW).line).toBe("2 tugas terjadwal · 1 menunggu untuk menyala"));
});

test("verdict: every branch in both languages", () => {
  const two = [held, paused({ id: "j2" })];
  const at = runWhen(soon.nextDueAt!, NOW);
  expect(jobsVerdict(two, false, NOW)).toEqual({ level: "unknown", title: "2 jobs, both paused", line: "" });
  expect(jobsVerdict([held], false, NOW).title).toBe("1 job, paused");
  expect(jobsVerdict([...two, held], true, NOW).title).toBe("3 jobs shown, more not loaded, all paused");
  expect(jobsVerdict([paused({ pauseReason: "budget" })], false, NOW).level).toBe("warn");
  expect(jobsVerdict([failing, soon], false, NOW)).toMatchObject({ level: "bad", title: "1 job failed last time" });
  expect(jobsVerdict([waiting], false, NOW)).toEqual({ level: "warn", title: "1 job waits for your OK", line: "1 job" });
  expect(jobsVerdict([running], false, NOW).title).toBe("1 job working now");
  expect(jobsVerdict([later, soon, held], false, NOW)).toEqual({ level: "good", title: `Next: Researcher, ${at}`, line: "3 jobs · 1 paused" });
  expect(jobsVerdict([done, held], false, NOW)).toEqual({ level: "unknown", title: "2 jobs, none scheduled", line: "1 paused" });
  inLang("id", () => {
    expect(jobsVerdict(two, false, NOW).title).toBe("2 tugas terjadwal, keduanya dijeda");
    expect(jobsVerdict([failing], false, NOW).title).toBe("1 tugas terjadwal gagal saat terakhir jalan");
    expect(jobsVerdict([waiting], false, NOW).title).toBe("1 tugas terjadwal menunggu persetujuan Anda");
    expect(jobsVerdict([running], false, NOW).title).toBe("1 tugas terjadwal sedang berjalan");
    expect(jobsVerdict([soon], false, NOW).title).toBe(`Berikutnya: Researcher, ${runWhen(soon.nextDueAt!, NOW)}`);
    expect(jobsVerdict([done], false, NOW).title).toBe("1 tugas terjadwal, tidak ada yang terjadwal");
  });
});

test("verdict: unsaved trials are not scheduled jobs", () => {
  const trial = paused({ id: "trial", draft: { missing: [], saved: false } });
  const three = [trial, { ...trial, id: "t2" }, { ...trial, id: "t3" }];
  const none = { level: "unknown", line: "" } as const;
  expect(jobsVerdict([trial], false, NOW)).toEqual({ ...none, title: "1 job not saved yet" });
  expect(jobsVerdict(three, false, NOW)).toEqual({ ...none, title: "3 jobs not saved yet" });
  inLang("id", () => {
    expect(jobsVerdict([trial], false, NOW)).toEqual({ ...none, title: "1 jadwal belum disimpan" });
    expect(jobsVerdict(three, false, NOW).title).toBe("3 jadwal belum disimpan");
  });
  expect(jobsVerdict([trial, held], false, NOW)).toEqual({ level: "unknown", title: "1 job, paused", line: "" });
  expect(jobsVerdict([trial, done], false, NOW)).toEqual({ level: "unknown", title: "1 job, none scheduled", line: "" });
  expect(jobsVerdict([trial, soon], false, NOW).line).toBe("1 job");
  expect(jobsVerdict([], false, NOW)).toEqual({ level: "unknown", title: "0 jobs, all paused", line: "" });
});

test("service off: an active job promises no time, in the row and on the verdict line; a paused one keeps only why", () => {
  expect(jobSentence(soon, NOW, true)).toEqual({ level: "warn", text: "Waits: the background service is off. Has not run yet." });
  expect(jobSentence(job({ nextDueAt: STARTED }), NOW, true).text).toStartWith("Waits: the background service is off.");
  expect(jobSentence(failing, NOW, true)).toMatchObject({ level: "bad", text: expect.stringMatching(/^Last run failed .*Waits: the background service is off\.$/) });
  for (const j of [paused({ pauseReason: "budget" }), waiting, job({ status: "done" })]) expect(jobSentence(j, NOW, true)).toEqual(jobSentence(j, NOW));
  for (const j of [paused(), paused(loop)]) expect(jobSentence(j, NOW, true).text).toBe("Paused.");
  inLang("id", () => expect(jobSentence(paused(), NOW, true).text).toBe("Dijeda."));
  expect(jobsVerdict([soon, later, paused()], false, NOW, true)).toEqual({ level: "warn", title: "2 jobs wait: the background service is off", line: "3 jobs · 1 paused" });
  expect(jobsVerdict([failing], false, NOW, true).line).toBe("1 job waits: the background service is off");
  expect(jobsVerdict([paused()], false, NOW, true)).toEqual(jobsVerdict([paused()], false, NOW));
  inLang("id", () => {
    expect(jobSentence(soon, NOW, true).text).toBe("Menunggu: layanan latar sedang mati. Belum pernah jalan.");
    expect(jobsVerdict([soon], false, NOW, true).title).toBe("1 tugas terjadwal menunggu: layanan latar sedang mati");
  });
});

test("Undo is offered only when the opposite action restores the job", () => {
  expect(undoRestores("pause", job(), NOW)).toBe(true);
  for (const j of [job(loop), job({ schedule: { every: 60, tz: "UTC" } }), job({ failStreak: 1 }), job({ retryOf: "r1" }), job({ runNowAt: STARTED }), job({ nextDueAt: STARTED })]) {
    expect(undoRestores("pause", j, NOW)).toBe(false);
  }
  expect(undoRestores("resume", held, NOW)).toBe(true);
  for (const j of [waiting, paused({ pauseReason: "errors" }), paused({ pauseReason: "budget" }), paused({ failStreak: 1 }), paused({ needsOk: true })]) {
    expect(undoRestores("resume", j, NOW)).toBe(false);
  }
});

const table = (rows: JobView[] | undefined, canWrite = true, error?: Error) =>
  renderToStaticMarkup(createElement(DataTable<JobView>, { label: "Jobs", rows, error, columns: jobColumns(canWrite, () => {}), rowKey: (j) => j.id, empty: "No jobs." }));

test("rows: a sentence and one labelled button; no dashes, no History without runs, nothing to press for a reader", () => {
  const html = table([held]);
  expect(html).toContain("Paused. Resume it and it runs next");
  expect(html).toContain('aria-label="Resume: Researcher"');
  expect(html).not.toContain("—");
  expect(html).not.toContain(">History<");
  expect(table([job({ lastRun: run() })])).toContain(">History<");
  const reader = table([held], false);
  expect(reader).not.toContain('aria-label="Resume: Researcher"');
  expect(reader).toContain('aria-label="Open: Researcher"');
});

test("empty and error states", () => {
  expect(table([])).toContain("No jobs.");
  expect(table(undefined, true, new Error("Couldn't load jobs. boom"))).toMatch(/role="alert"[\s\S]*Couldn&#x27;t load jobs\./);
});
