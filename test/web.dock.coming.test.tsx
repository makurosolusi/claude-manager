import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { readLine, RemindLine, understood } from "../src/web/components/reminder.line.tsx";
import { Elsewhere, elsewhereLine, elsewhereOf } from "../src/web/components/workspace.dock.elsewhere.tsx";
import { nowCard, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { ComingView, comingMeta, comingOf, failReason, hasComing, JobRow, nextWords, remindAction } from "../src/web/components/workspace.dock.coming.tsx";
import { DockCard, openAndFocus } from "../src/web/components/workspace.dock.cards.tsx";
import { CardMenu } from "../src/web/components/workspace.dock.menu.tsx";
import { ServerGone } from "../src/web/components/workspace.dock.tsx";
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
const view = (c: ReturnType<typeof of>, onRun: ((j: JobView) => void) | undefined = noop) => renderToStaticMarkup(createElement(ComingView, { c, now: NOW, busy: false, onDone: noop, onSnooze: noop, onMoveAll: noop, onRun }));
/** Visible text only. */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

describe("Reminders", () => {
  test("a due reminder takes two lines, with Done and Snooze, and no word about a scope", () => {
    const out = view(of([rem("r1", at(8), "Pay the server")]));
    expect(text(out)).toMatch(/^Pay the server Overdue · 2h Done Snooze/);
    expect(out).toContain('aria-label="Mark done: Pay the server"');
    expect(out).toContain('aria-label="Snooze: Pay the server"');
    expect(out).not.toContain("Global");
    expect(out).toContain("max-sm:after:absolute");
  });
  test("a running job says for how long; a job to come says its last result, with no alarm or Run again: Needs you has that", () => {
    const jobs = [job("j1"), job("j2"), job("j3", { nextDueAt: at(19) })];
    const c = of([], jobs, { j1: run("j1", "failed", "exit 1"), j2: run("j2", "running"), j3: run("j3", "ok") });
    const out = text(view(c));
    expect(out).toContain("Brief j2 Live: Working now · 1h");
    expect(view(c).match(/data-act="run"/g)).toHaveLength(1);
    expect(out).toContain("Brief j1 18:00 · in 8h Last run: failed");
    expect(out).toContain("Brief j3 19:00 · in 9h Last run: OK");
    expect(out).not.toContain("Run again");
    expect(view(c)).not.toContain("tone-danger");
    expect(comingMeta(c, NOW)).toBe("1 running");
  });
  test("the next 5 things, reminders and jobs together, soonest first, each with its countdown", () => {
    const c = of([rem("r1", at(11), "Call"), rem("r2", at(20), "Late one")], Array.from({ length: 5 }, (_, i) => job(`j${i}`, { nextDueAt: at(12 + i) })));
    const out = text(view(c));
    expect(out).toStartWith("Call 11:00 · in 1h Brief j0 12:00 · in 2h");
    expect(out).toContain("Brief j3 15:00 · in 5h");
    expect(out).not.toContain("Brief j4");
    expect(out).not.toContain("Late one");
  });
  test("a job made from one sentence goes by its title, with the sentence on hover; other jobs keep their brief", () => {
    const ask = job("j1", { type: "ask", agent: "", title: "AI news", brief: "every morning find five news about AI" });
    const coming = view(of([], [ask, job("j2", { title: "Not shown", nextDueAt: at(19) })]));
    expect(text(coming)).toStartWith("AI news 18:00 · in 8h");
    expect(text(coming)).toContain("Brief j2 19:00");
    expect(coming).toContain('title="every morning find five news about AI"');
    const live = view(of([], [ask], { j1: run("j1", "running") }));
    expect(text(live)).toStartWith("AI news Live:");
    expect(nextWords(of([], [ask]).next!, NOW)).toBe("18:00, AI news");
    expect(text(renderToStaticMarkup(createElement(JobRow, { job: ask, run: run("j1", "failed", "exit 1"), now: NOW, busy: false, onRun: noop })))).toBe("AI news Failed: Exit 1 Run again");
  });
  test("something to come is enough to show the card", () => {
    expect(hasComing(of([], [job("j1")]))).toBe(true);
    expect(hasComing(of([]))).toBe(false);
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
    expect(comingMeta(of([]), NOW)).toBe("Nothing planned");
  });
  test("more than 5 rows wait on the next page", () => {
    const jobs = Array.from({ length: 7 }, (_, i) => job(`j${i}`));
    expect(text(view(of([], jobs, Object.fromEntries(jobs.map((j) => [j.id, run(j.id, "running")])))))).toContain("1–5 of 7");
  });
  test("more than three overdue are one line that opens, with one button that moves them all", () => {
    const due = (n: number) => of(Array.from({ length: n }, (_, i) => rem(`r${i}`, at(1, i))));
    const out = view(due(5));
    expect(text(out)).toBe("5 overdue Move all to tomorrow");
    expect(out).toMatch(/<button type="button" aria-expanded="false"[^>]*>.*5 overdue<\/button>/);
    expect(text(view(due(3)))).not.toContain("Move all");
    expect(view(due(3))).toContain('aria-label="Mark done: Reminder r2"');
  });
});

describe("Remind me… in one line (W7)", () => {
  const line = (v: string) => understood(readLine(v, NOW), NOW);
  test("what was understood stands under the field, in both languages", () => {
    expect(line("bayar server besok jam 9")).toBe("Tomorrow 09:00 · bayar server");
    expect(line("call the bank tomorrow 9am")).toBe("Tomorrow 09:00 · call the bank");
    expect(line("ingatkan saya untuk bayar server besok")).toBe("Tomorrow 09:00 · bayar server");
    expect(line("Remind me to call the bank tonight")).toBe("Today 18:00 · call the bank");
  });
  test("a repeating one says so; words without one clear time say nothing", () => {
    expect(line("bayar kos tiap senin jam 8")).toBe("Every Monday 08:00 · bayar kos");
    expect(line("minum obat tiap hari")).toBe("Every day 09:00 · minum obat");
    expect(line("minum air tiap jam")).toBe("Every hour · minum air");
    expect(line("rapat besok jam 3")).toBeNull();
    expect(line("bayar server")).toBeNull();
  });
  const card = (onAdded: (() => void) | undefined, collapsed: boolean) => renderToStaticMarkup(createElement(DockCard, {
    id: "coming", title: "Reminders", menu: createElement(CardMenu, { id: "coming", title: "Reminders", action: remindAction(onAdded) }), collapsed,onToggle: noop, children: createElement(RemindLine, { onAdded: noop }),
  }));
  test("the card's title stays on one line, cut with the full name on hover", () => {
    expect(card(noop, true)).toContain('<span title="Reminders" class="max-w-full min-w-0 truncate leading-5 text-sm font-semibold">Reminders</span>');
  });
  test("the card's menu has the action, open or closed, outside the line that toggles; none on a page that may not write", () => {
    for (const collapsed of [true, false]) {
      const out = card(noop, collapsed);
      expect(out).toContain('aria-label="Actions for Reminders"');
      expect(out.indexOf('role="menuitem"')).toBeGreaterThan(out.indexOf("</details>"));
      expect(out).toContain("Remind me</span>");
      expect(out).toContain("pr-11");
    }
    expect(card(undefined, false)).not.toContain("Actions for Reminders");
  });
  test("the button opens the card and focuses the field, and never closes it", () => {
    const field = remindAction(noop)!.focus;
    expect(card(noop, true)).toContain(`${field.slice(1, -1)}=""`);
    for (const open of [false, true]) {
      const seen: string[] = [];
      const details = { open, querySelector: (selector: string) => ({ focus: () => seen.push(`${selector} ${details.open}`) }) };
      openAndFocus(details as unknown as HTMLDetailsElement, field);
      expect(details.open).toBe(true);
      expect(seen).toEqual([`${field} true`]);
    }
  });
});

describe("Working now: other projects (W19)", () => {
  const mgr = (id: string, project: string, status: string, over = {}) => ({ id, cwd: `/work/${project}`, projectKey: project, status, agent: "manager", callName: id, ...over }) as unknown as ManagerRow;
  const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
  const quiet: RunData = { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] };
  const rows = elsewhereOf([mgr("me", "app", "working"), mgr("twin", "app", "working"), mgr("kucing", "toko-online", "working", { workers: 2 }), mgr("elang", "blog", "needs_you"), mgr("rusa", "old", "exited"), mgr("gajah", "idle", "waiting")], "me", NOW);
  test("who works or waits in another project, who waits first; not this project, nobody at rest", () => {
    expect(rows.map((r) => [r.call, r.project, r.waits])).toEqual([["Elang", "blog", true], ["Kucing", "toko-online", false]]);
    expect(elsewhereOf([mgr("kucing", "toko-online", "working")], "unknown", NOW)).toEqual([]);
  });
  test("one closed line, a link for each", () => {
    expect(elsewhereLine(rows)).toBe("2 more in blog and toko-online");
    expect(elsewhereLine([...rows, { ...rows[0]!, project: "c" }, { ...rows[0]!, project: "d" }])).toBe("4 more in blog, toko-online and 2 others");
    const out = renderToStaticMarkup(createElement(Elsewhere, { rows }));
    expect(out).toMatch(/^<details class/); // closed
    expect(out).toContain('href="#/workspace?chat=kucing"');
    expect(text(out)).toContain("Kucing · toko-online 2 helpers");
  });
  test("work there never brings the card up in a quiet chat; somebody who waits for him does", () => {
    const working = rows.filter((r) => !r.waits);
    expect(nowCard(quiet, undefined, working).facts.content).toBe(false);
    expect(nowCard(quiet, undefined, rows)).toMatchObject({ facts: { content: true }, warn: true, meta: "1 waits for you" });
    expect(nowCard({ ...quiet, live: true, mood: "planning" }, undefined, working)).toMatchObject({ facts: { content: true }, count: { n: 1 }, meta: "1 working" });
  });
});

describe("the rule of the column", () => {
  test("content or an error of its own shows the card; an empty one stays as one line, unless its line stands elsewhere", () => {
    expect(placeOf({ content: true }, false)).toBe("card");
    expect(placeOf({ content: false, fail: { offline: false, message: "500" } }, false)).toBe("card");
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
  test("a move is said aloud, counted among the cards he sees", () => {
    expect(movedText("files", ["work", "files", "notes", "now"], ["work", "files", "now"])).toBe("Results moved to position 2 of 3");
  });
});
