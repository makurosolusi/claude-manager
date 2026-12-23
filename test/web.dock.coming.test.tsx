import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComingView, comingMeta, comingOf, failReason, JobRow, nextWords } from "../src/web/components/workspace.dock.coming.tsx";
import { QuietLine, ServerGone } from "../src/web/components/workspace.dock.tsx";
import type { JobRun, JobView } from "../src/web/lib/jobs.client.ts";
import type { Reminder } from "../src/web/lib/reminders.client.ts";
import { failOf } from "../src/web/lib/workspace.dock.read.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { movedText } from "../src/web/lib/workspace.dock.reorder.ts";
import { placeOf, serverGone, settle } from "../src/web/lib/workspace.dock.rule.ts";

// test-only fixtures, in local time so "today" is today on every machine
const NOW = new Date(2026, 11, 19, 10, 0).getTime();
const at = (h: number, m = 0, day = 19) => new Date(2026, 11, day, h, m).toISOString();
const rem = (id: string, due: string, text = `Reminder ${id}`): Reminder => ({ id, text, due, scope: "global", author: "owner", status: "open", createdAt: at(1), updatedAt: at(1) });
const job = (id: string, over: Partial<JobView> = {}): JobView => ({
  id, type: "schedule", agent: "researcher", project: "/work/acme/app", brief: `Brief ${id}`, schedule: { at: "09:00", tz: "UTC" },
  caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, expiresAt: at(10, 0, 29), status: "active", runs: 3, failStreak: 0,
  nextDueAt: at(18), createdBy: "owner", createdAt: at(1), updatedAt: at(1), spentToday: 0, waitingForOk: false, ...over,
});
const run = (jobId: string, status: JobRun["status"], summary?: string): JobRun => ({ id: "r1", jobId, n: 1, managerId: "m1", startedAt: at(9), status, ...(summary ? { summary } : {}) });
const of = (reminders: Reminder[], jobs: JobView[] = [], runs: Record<string, JobRun> = {}) => comingOf(reminders, jobs, (id) => runs[id], NOW);
const noop = () => {};
const view = (c: ReturnType<typeof of>, onRun: ((j: JobView) => void) | undefined = noop) => renderToStaticMarkup(createElement(ComingView, { c, now: NOW, busy: false, onDone: noop, onSnooze: noop, onRun }));
/** Visible text only. */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

describe("Coming up", () => {
  test("a due reminder takes two lines, with Done and Snooze, and no word about a scope", () => {
    const out = view(of([rem("r1", at(8), "Pay the server")]));
    expect(text(out)).toMatch(/^Pay the server Overdue · 2h Done Snooze/);
    expect(out).toContain('aria-label="Mark done: Pay the server"');
    expect(out).toContain('aria-label="Snooze: Pay the server"');
    expect(out).not.toContain("Global");
    expect(out).toContain("max-sm:h-11");
  });
  test("a running job says for how long; a healthy or failed one takes no row: Needs you has the failed one, until he dismisses it", () => {
    const jobs = [job("j1"), job("j2"), job("j3", { nextDueAt: at(19) })];
    const c = of([], jobs, { j1: run("j1", "failed", "exit 1"), j2: run("j2", "running"), j3: run("j3", "ok") });
    const out = text(view(c));
    expect(out).toContain("Brief j2 Live: Running now · 1h");
    expect(out).toContain("Next: 18:00, Brief j1");
    expect(out).not.toMatch(/Failed|Run again|Last run/);
    expect(view(c)).not.toContain("tone-danger");
    expect(comingMeta(c, NOW)).toBe("1 running");
  });
  test("the panel's row of a failed job gives its reason and Run again, but not on a page that may not write", () => {
    const row = (onRun?: (j: JobView) => void) => text(renderToStaticMarkup(createElement(JobRow, { job: job("j1"), run: run("j1", "failed", "exit 1"), now: NOW, busy: false, onRun })));
    expect(row(noop)).toBe("Brief j1 Failed: Exit 1 Run again");
    expect(row()).toBe("Brief j1 Failed: Exit 1");
    expect(failReason(job("j1"), run("j1", "timeout"))).toBe("Took too long");
  });
  test("one nearest thing ahead, reminder or job, in one line; another day keeps its name", () => {
    const c = of([rem("r1", at(9, 0, 20), "Call"), rem("r2", "next-session")], [job("j1", { brief: "news summary" }), job("j2", { status: "paused", nextDueAt: at(11) })]);
    expect(nextWords(c.next!, NOW)).toBe("18:00, news summary");
    expect(comingMeta(c, NOW)).toBe("18:00, news summary");
    expect(nextWords(of([rem("r1", at(9, 0, 20), "Call")]).next!, NOW)).toBe("Tomorrow 09:00, Call");
    expect(comingMeta(of([rem("r1", at(8))], [job("j1")], { j1: run("j1", "running") }), NOW)).toBe("1 due · 1 running");
  });
  test("nothing planned: one sentence, no examples for programmers", () => {
    expect(text(view(of([])))).toBe("No reminders and no scheduled jobs.");
  });
  test("more than 5 rows wait behind Show more", () => {
    expect(text(view(of(Array.from({ length: 7 }, (_, i) => rem(`r${i}`, at(1, i))))))).toContain("Show more (2 left)");
  });
});

describe("the rule of the column", () => {
  test("content or an error of its own shows the card; only a line, or a card he kept, is one line; else nothing", () => {
    expect(placeOf({ content: true }, false)).toBe("card");
    expect(placeOf({ content: false, fail: { offline: false, message: "500" } }, false)).toBe("card");
    expect(placeOf({ content: false, line: "18:00" }, false)).toBe("line");
    expect(placeOf({ content: false }, true)).toBe("line");
    expect(placeOf({ content: false }, false)).toBe("none");
  });
  test("the server gone is one message for the column, with the oldest time, and no card's own", () => {
    const fail = { offline: true, message: "" };
    expect(placeOf({ content: false, fail }, false)).toBe("none");
    expect(serverGone([{ content: true }, { content: true, fail, okAt: 9 }, { content: true, fail, okAt: 5 }])).toEqual({ since: 5 });
    expect(serverGone([{ content: true, fail: { offline: false, message: "500" }, okAt: 5 }])).toBeNull();
    const out = text(renderToStaticMarkup(createElement(ServerGone, { since: new Date(2026, 11, 19, 14, 2).getTime() })));
    expect(out).toBe("claude-manager does not answer. This is as of 14:02. Trying again…");
  });
  test("every client's unanswered call reads as gone, a refusal does not", () => {
    expect(failOf(new FilesError("GET", "/x", 0, "The dashboard did not answer")).offline).toBe(true);
    expect(failOf(new Error("GET /api/jobs failed: network error (Failed to fetch)")).offline).toBe(true);
    expect(failOf(new FilesError("GET", "/x", 500, "boom"))).toEqual({ offline: false, message: "boom" });
  });
  test("while he points at the column nothing joins and nothing leaves; a card he just turned on joins at once", () => {
    expect(settle(["work", "coming"], ["work", "now"], [], true)).toEqual({ shown: ["work", "coming"], waiting: ["now"] });
    expect(settle(["work"], ["work", "notes"], ["notes"], true)).toEqual({ shown: ["work", "notes"], waiting: [] });
    expect(settle(["work", "coming"], ["work", "now"], [], false)).toEqual({ shown: ["work", "now"], waiting: [] });
    expect(settle([], ["now"], [], true)).toEqual({ shown: ["now"], waiting: [] }); // nothing there to push away
  });
  test("nothing at all: one calm line with what comes next", () => {
    expect(text(renderToStaticMarkup(createElement(QuietLine, { next: { at: at(18), text: "news summary", href: "#/jobs/j1" }, now: NOW })))).toBe("All quiet here. Next: 18:00, news summary");
  });
  test("a move is said aloud, counted among the cards he sees", () => {
    expect(movedText("files", ["work", "files", "notes", "now"], ["work", "files", "now"])).toBe("Images moved, 2 of 3");
  });
});
