import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ActivityDigest } from "../src/web/components/activity.digest.tsx";
import { type FeedItem, foldDays, fromAnswers, fromReminders, fromWork } from "../src/web/lib/activity.feed.ts";
import { approvalAnswer } from "../src/web/lib/answer.detail.ts";
import { rowText } from "../src/web/lib/activity.sentence.ts";
import { activityVerdict } from "../src/web/lib/activity.verdict.ts";

afterEach(() => setCurrentLang("en"));

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const manager = () => "Max";
const chat = (id: string, h: number) => ({
  kind: "work" as const, id, at: at(h), firstAt: at(h), day: "2026-12-20", sessionId: "s1", who: "main", title: "Fix the cart", project: "api",
  counts: { commands: 1, files: 0, web: 0, helpers: 0, other: 0 }, costUsd: 0.5,
});
const problem = { kind: "problem" as const, id: "p", at: at(1), where: "host" as const, text: "disk slow", times: 1 };
const items = fromWork([problem, chat("a", 3), chat("b", 4)]);
const text = (list: FeedItem[]) => rowText(foldDays(list, NOW)[0]!, manager);

test("the sentence counts what is new since the last look, in both languages", () => {
  expect(activityVerdict(items, at(3.5), NOW)).toEqual({ level: "warn", title: "Since you last looked, 3 hours ago: 1 chat worked, 1 problem" });
  setCurrentLang("id");
  expect(activityVerdict(items, at(3.5), NOW).title).toBe("Sejak terakhir Anda lihat, 3 jam lalu: 1 chat bekerja, 1 kendala");
});

test("nothing new, first visit and a failed source, in both languages", () => {
  expect(activityVerdict(items, at(0.5), NOW).title).toBe("Nothing new since you last looked");
  expect(activityVerdict(items, null, NOW).title).toBe("Today: 1 chat worked, 1 problem");
  expect(activityVerdict([], at(1), NOW, { failed: true }).level).toBe("unknown");
  expect(activityVerdict(items, at(10), NOW, { more: true }).title).toContain("at least 1 chat worked");
  setCurrentLang("id");
  expect(activityVerdict(items, at(0.5), NOW).title).toBe("Tidak ada yang baru sejak terakhir Anda lihat");
  expect(activityVerdict(items, null, NOW).title).toBe("Hari ini: 1 chat bekerja, 1 kendala");
});

test("each kind of row reads as a sentence", () => {
  expect(text(fromWork([chat("a", 3), chat("b", 4)]))).toEqual({ name: "Session in api", what: "Fix the cart", meta: ["2 times", "$1.00"] });
  expect(text(fromWork([problem]))).toEqual({ name: "Background app", what: "Failed: disk slow", meta: [] });
  expect(text(fromWork([{ ...problem, text: "" }])).what).toBe("A background step failed");
  expect(text(fromWork([{ ...problem, text: "x".repeat(200) }])).what).toHaveLength("Failed: ".length + 90);
  expect(text(fromWork([{ kind: "model", id: "m", at: at(1), purpose: "memory_tidy", model: "m", costUsd: null, state: "failed", why: "limit" }])).what)
    .toBe("Tidying the project's memory failed: A usage limit was reached");
  expect(text(fromReminders([{ at: at(1), by: "owner", op: "add", id: "r1" }])).what).toBe("r1");
  const decision = { id: "d", at: at(1), worker: "coder", decision: "granted", summary: "bun add x", project: "/p/shop", riskCheck: { risk: "low" }, managerId: "m1" };
  expect(text([{ key: "d:d", at: at(1), source: "decisions", record: decision as never }]).what).toBe("asked for bun add x; Max allowed it");
  const answer = { who: { name: "Manager", face: "main" }, managerId: "m1", what: "Ask a question", answer: "Denied", answerTone: "danger", fields: [["Tool", "AskUserQuestion"]] };
  expect(text([{ key: "a:1", at: at(1), source: "answers", answer: answer as never }])).toEqual({ name: "Max", what: "wanted to ask you a question; it was refused", meta: [] });
  const row = { id: "n", ts: at(1), role: "coder", decision: "deny", rule: "x", cap: "git.push", detail: { command: "git push" } };
  expect(text([{ key: "n:n", at: at(1), source: "notices", group: { row: row as never, count: 3, ids: [] } }]).meta).toEqual(["3 times"]);
  setCurrentLang("id");
  expect(text(fromWork([chat("a", 3)])).name).toBe("Sesi di api");
  expect(text(fromWork([problem])).what).toBe("Gagal: disk slow");
  expect(text(fromReminders([{ at: at(1), by: "owner", op: "add", id: "r1" }])).meta).toEqual(["oleh Anda"]);
});

test("a name is said once, a setting by its label, you as you, and an empty chat says what it was", () => {
  const change = (rule: string) => text([{ key: "n:c", at: at(1), source: "notices", group: { row: { id: "c", ts: at(1), role: "main", decision: "notice", rule, cap: "control", detail: { agent: "manager" } } as never, count: 1, ids: [] } }]);
  const resumed = change("manager-change:managers.resume");
  expect(resumed.what).toBe("Resumed a manager");
  expect(resumed.name).toContain("Max");
  expect(change("manager-change:config.ownerLanguage").what).toBe("Changed the setting Managers write to me in");
  expect(text(fromReminders([{ at: at(1), by: "owner", op: "add", id: "r1" }])).meta).toEqual(["by you"]);
  const empty = { ...chat("e", 1), title: "", counts: { commands: 0, files: 0, web: 0, helpers: 0, other: 0 } };
  expect(text(fromWork([empty])).what).toBe("Short chat, no files or commands");
  expect(text(fromWork([{ ...empty, counts: { ...empty.counts, commands: 2 } }])).what).toBe("2 commands");
});

const answered = (by: string, status: "allowed" | "denied", tool: string, kind: "question" | "plan" | "tool") => {
  const approval = { id: "a", managerId: "m1", requestId: "r", tool, kind, input: { command: "git push" }, createdAt: at(2), expiresAt: null, status, by, answeredAt: at(1) };
  return text(fromAnswers([approvalAnswer(approval, {})], true)).what;
};

test("an answer nobody gave never reads as refused, and a manager's answer never as yours", () => {
  for (const by of ["timeout", "away"]) {
    expect(answered(by, "denied", "AskUserQuestion", "question")).toBe("wanted to ask you a question; nobody answered");
    expect(answered(by, "denied", "ExitPlanMode", "plan")).toBe("wanted to go ahead with its plan; nobody answered");
    expect(answered(by, "denied", "Bash", "tool")).toBe("asked to use Bash: git push; nobody answered");
  }
  expect(answered("manager:m2", "allowed", "AskUserQuestion", "question")).toBe("asked a question; a manager answered");
  expect(answered("manager:m2", "denied", "AskUserQuestion", "question")).toBe("wanted to ask a question; a manager refused it");
  expect(answered("manager:m2", "allowed", "ExitPlanMode", "plan")).toBe("asked to go ahead with its plan; a manager allowed it");
  expect(answered("manager:m2", "allowed", "Bash", "tool")).toBe("asked to use Bash: git push; a manager allowed it");
  expect(answered("manager:m2", "denied", "Bash", "tool")).toBe("asked to use Bash: git push; a manager refused it");
  expect(answered("loopback", "allowed", "AskUserQuestion", "question")).toBe("asked you a question; you answered");
  setCurrentLang("id");
  expect(answered("manager:m2", "allowed", "ExitPlanMode", "plan")).toBe("meminta lanjut dengan rencananya; seorang manager mengizinkan");
  expect(answered("timeout", "denied", "AskUserQuestion", "question")).toBe("ingin bertanya kepada Anda; tidak ada yang menjawab");
});

test("a known background failure reads as a plain sentence; an unknown one keeps its text", () => {
  const what = (t: string) => text(fromWork([{ ...problem, text: t }])).what;
  expect(what("secrets: *** show-keychain-info exited 50: security: gone")).toBe("Could not read the keychain");
  expect(what("unhandled rejection; the host keeps running: database is locked")).toBe("The database was busy; the app kept running");
  expect(what("people chat: GET /")).toBe("People chat had an error");
  setCurrentLang("id");
  expect(what("people chat: POST /send")).toBe("Chat orang mengalami kesalahan");
  setCurrentLang("en");
  expect(what("claude version unknown, keeping none but no outdated warning from it: claude --version timed out")).toBe("Could not read the Claude Code version");
  expect(what("jobs: database is locked")).toBe("Failed: jobs: database is locked");
});

test("a sentence gets two lines on a phone", () => {
  const out = renderToStaticMarkup(createElement(ActivityDigest, { rows: foldDays(items, NOW) }));
  expect(out).toContain("max-sm:line-clamp-2");
});

test("a row is a closed button, and the Earlier line divides new from seen", () => {
  const out = renderToStaticMarkup(createElement(ActivityDigest, { rows: foldDays(items, NOW), since: at(2) }));
  expect(out).toContain('aria-expanded="false"');
  expect(out).toContain("2 times");
  expect(out.indexOf("Failed: disk slow")).toBeLessThan(out.indexOf("Earlier"));
  expect(out.indexOf("Earlier")).toBeLessThan(out.indexOf("Fix the cart"));
  expect(out).not.toContain("Technical note");
});
