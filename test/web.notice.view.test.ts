import { afterEach, describe, expect, test } from "bun:test";
import { failoverNote } from "../src/host/connection.resume.ts";
import { crashNote, HOST_RESTART_NOTE } from "../src/host/crash.recovery.ts";
import { jobWakeText } from "../src/host/job.runner.ts";
import { sleepNoticeText } from "../src/host/sleep.notice.ts";
import { reminderWakeText } from "../src/host/autopilot.wake.ts";
import { watchText, type WatchLine } from "../src/host/workers.text.ts";
import { Ring } from "../src/host/chat.ring.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { clashNote } from "../src/since/since.host.ts";
import { answerTurn } from "../src/tasks/questions.host.ts";
import { commentNote, createNote, priorityNote, statusNote } from "../src/tasks/tasks.owner.ts";
import { noticeViews, titleHelper } from "../src/web/lib/notice.view.ts";

const AGENT = "a1b2c3d4e5f60718";
const names = [`helper coder (${AGENT})`, "helper tester (b7c8d9e0f1a2b3c4)"];
const FILE = "/Users/x/Projects/shop/test/web.ideas.read.test.ts";
const clash = clashNote({ file: FILE, taskIds: [] }, names);
const watch = (detail: string, over: Partial<WatchLine> = {}) => watchText({ rid: "r-a1b2c3d4", type: "tester", elapsedMin: 10, expectedMin: 40, detail, suggest: "check the link or the command", ...over });
const task = { id: 7, title: "Add login", body: "with email", priority: 2, status: "todo" } as never;
const job = jobWakeText({ id: "j1", type: "loop", agent: "coder", brief: "tidy", caps: { maxRuns: 3 } } as never, { id: "r1", n: 1 } as never);

/** [sample, English title, Indonesian title] */
const CASES: readonly [string, string, string][] = [
  [clash, "Two helpers are changing the same file", "Dua helper mengubah file yang sama"],
  [clashNote({ file: FILE, taskIds: [] }, [...names, "helper x (c1)"]), "Several helpers are changing the same file", "Beberapa helper mengubah file yang sama"],
  [watch('long-cmd "bun test" 6m'), "tester has worked 10 of 40 minutes", "tester sudah bekerja 10 dari 40 menit"],
  [watch("hang: no output 9m"), "tester has shown nothing for 9 minutes", "tester tidak menghasilkan apa pun selama 9 menit"],
  [watch('polling "gh run view" ×6/10m'), "tester keeps checking the same thing over and over", "tester terus memeriksa hal yang sama berulang-ulang"],
  [watch("overtime, no progress 15m"), "tester is taking longer than expected", "tester bekerja lebih lama dari perkiraan"],
  [watch("pseudo-work: 90k tokens/15m, no progress"), "tester is working hard but not getting further", "tester sibuk tetapi tidak maju"],
  [watch("loop 1: the same command failed 3 times"), "tester is repeating itself", "tester mengulang hal yang sama"],
  [watch("wait-dead: ended 4m ago, still listed running"), "tester has finished but still shows as running", "tester sudah selesai tetapi masih tercatat berjalan"],
  [watch("over-budget: 90k/60k work tokens"), "tester has used more than planned", "tester memakai lebih banyak dari rencana"],
  [watch("late: bun build · 3/10", { rid: "shell-abc", type: "shell" }), "A background command is taking longer than expected", "Perintah di latar belakang lebih lama dari perkiraan"],
  [reminderWakeText({ id: "r1", text: "call Bo" } as never), "A reminder is due", "Ada pengingat"],
  [failoverNote("main", "rate-limited" as never, "spare"), "Switched to another connection", "Pindah ke koneksi lain"],
  [HOST_RESTART_NOTE, "Restarted while it was working", "Dimulai ulang di tengah pekerjaan"],
  [crashNote(new Ring(), []), "Restarted after an error", "Dimulai ulang setelah error"],
  [createNote(task), "You added a task", "Anda menambah tugas"],
  [commentNote(task, "looks off"), "You commented on a task", "Anda mengomentari tugas"],
  [priorityNote(task), "You changed the priority of a task", "Anda mengubah prioritas tugas"],
  [statusNote(task, "doing" as never), "You moved a task", "Anda memindahkan tugas"],
  [sleepNoticeText({ action: "on", until: Date.now() } as never, "owner"), "You turned sleep mode on", "Anda menyalakan mode tidur"],
  [sleepNoticeText({ action: "off" } as never, "owner"), "You turned sleep mode off", "Anda mematikan mode tidur"],
  [answerTurn([{ id: 1, text: "Which colour?", answer: "Blue" } as never]), "You answered a question", "Anda menjawab pertanyaan"],
  [job, "A scheduled job started", "Pekerjaan terjadwal dimulai"],
  // The next three are built inside their callers (host.policy.ts, token.tick.ts, tasks.decide.ts), with no function to call.
  ["[claude-manager] Owner approved: main.push. Retry the blocked step.", "You approved a request", "Anda menyetujui permintaan"],
  ['[claude-manager] High token use: $4.20 last hour. 3 helpers ran in one hour: start fewer. Opus needs "Why opus:" till midnight. Don\'t ask him.', "A lot was used in the last hour", "Pemakaian tinggi dalam satu jam terakhir"],
  ['[claude-manager] Owner put off T-7 "Add login" (now todo).', "You put a task off", "Anda menunda tugas"],
  ['[claude-manager] The request T-7 "Add login" was put off until now: it is back in todo. Continue it.', "A task you put off is back", "Tugas yang Anda tunda kembali"],
  ['[claude-manager] The task T-7 "Add login" was put off until now: it is back in todo. Continue it.', "A task you put off is back", "Tugas yang Anda tunda kembali"],
  ['[claude-manager] Owner accepted the result of T-7 "Add login" (now done).', "You accepted a result", "Anda menerima hasilnya"],
];

afterEach(() => setCurrentLang("en"));

describe("noticeViews", () => {
  test("every kind has a plain sentence in both languages, with the original kept", () => {
    for (const [sample, en, id] of CASES) {
      for (const [lang, title] of [["en", en], ["id", id]] as const) {
        setCurrentLang(lang);
        const views = noticeViews(sample);
        expect(views.map((v) => v.title)).toEqual([title]);
        expect(views[0]!.raw).toBe(sample);
        expect(views[0]!.title).not.toMatch(/[0-9a-f]{12}|\[watch|\//i);
      }
    }
  });
  test("a clash and a watch line in one text are two notices; ids and paths stay out of the titles", () => {
    const line = watch('long-cmd "bun test --x" 6m');
    for (const joined of [`${clash}\n\n${line}`, `${clash}\n[claude-manager] ${line}`, `${clash}\n\n[claude-manager] ${line}`]) {
      const [a, b] = noticeViews(joined);
      expect(noticeViews(joined)).toHaveLength(2);
      expect(a).toMatchObject({ kind: "clash", helpers: [{ role: "coder", id: AGENT }, { role: "tester" }], files: [FILE], raw: clash });
      expect(b).toMatchObject({ kind: "watch", tone: "neutral", line: "One command has been running for 6 minutes", helpers: [{ role: "tester", id: "a1b2c3d4" }] });
      expect(b!.raw).toContain("bun test --x");
      expect(`${a!.title}${b!.title}`).not.toMatch(/[0-9a-f]{12}|\/|bun /i);
    }
  });
  test("tasks carry their number", () => {
    expect(noticeViews(createNote(task))[0]).toMatchObject({ tasks: [7], line: "Add login" });
  });
  test("hostile and unknown text keeps its own words and never titles an id or a path", () => {
    const html = '<img src=x onerror="alert(1)">';
    for (const t of [html, `${"word ".repeat(5000)}end`, "[watch a1b2c3d4 tester 10m/40m · hang: no", `See ${AGENT} now.`, "Read /etc/passwd now.", watch("something new 3m")]) {
      const [v] = noticeViews(t);
      expect(v!.kind).toBe("unknown");
      expect(v!.raw).toBe(t);
      expect(v!.title).not.toMatch(/[0-9a-f]{12}|\/etc/i);
    }
    expect(noticeViews("Restarted")[0]).toMatchObject({ title: "Restarted", plain: true });
    expect(noticeViews("Something odd. And more.")[0]).toMatchObject({ title: "Something odd." });
    expect(noticeViews("Something odd. And more.")[0]!.plain).toBeUndefined();
  });
  test("a text with no short first sentence gets a neutral title and keeps every word as its body", () => {
    const text = `${"word ".repeat(60)}end`;
    for (const [lang, title] of [["en", "A note from the app"], ["id", "Catatan dari aplikasi"]] as const) {
      setCurrentLang(lang);
      expect(noticeViews(`[claude-manager] ${text}`)[0]).toMatchObject({ title, body: text });
    }
    expect(noticeViews("Restarted")[0]!.body).toBeUndefined();
  });
  test("a title that starts with its one helper names it there", () => {
    expect(titleHelper(noticeViews(watch("hang: no output 9m"))[0]!)).toMatchObject({ role: "tester" });
    expect(titleHelper(noticeViews(clash)[0]!)).toBeUndefined();
    expect(titleHelper(noticeViews(watch("late: bun build", { rid: "shell-abc", type: "shell" }))[0]!)).toBeUndefined();
  });
});
