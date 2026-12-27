import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JobsEmpty } from "../src/web/components/job.empty.tsx";
import { runWait } from "../src/web/components/job.toast.tsx";
import { stepValue } from "../src/web/components/job.form.limits.tsx";
import { WhenSection } from "../src/web/components/job.form.when.tsx";
import { filterOptions, placePanel } from "../src/web/components/job.picker.tsx";
import { AdvancedSection, wayOf } from "../src/web/components/job.form.advanced.tsx";
import { inAdvanced } from "../src/web/components/job.form.tsx";
import { projectOptions, WhatSection, WhoSection } from "../src/web/components/job.form.what.tsx";
import type { Job } from "../src/jobs/job.types.ts";
import { blockedReason, closeRelay, editBody, EMPTY_FORM, exampleJobs,formOf, isDirty, loadDraft, saveDraft, jobBody, limitError, limitsSummary, serverField, validateForm, worstCase, type JobForm } from "../src/web/lib/job.form.model.ts";
import { fmtRun, nextRuns, parseCron, scheduleOf, scheduleSummary } from "../src/web/lib/job.schedule.ts";

const TZ = "Asia/Jakarta"; // UTC+7, no DST
// Friday 4 Dec 2026, 10:00 in Jakarta.
const NOW = Date.parse("2026-12-04T03:00:00.000Z");
const form = (over: Partial<JobForm> = {}): JobForm => ({ ...EMPTY_FORM, agent: "reviewer", project: "/work/app", brief: "Review open PRs", ...over });

test("presets turn into the schedule the API takes", () => {
  expect(scheduleOf(form({ preset: "daily", at: "07:30" }))).toEqual({ schedule: { at: "07:30" } });
  expect(scheduleOf(form({ preset: "weekdays", at: "09:00" }))).toEqual({ schedule: { at: "09:00", days: [1, 2, 3, 4, 5] } });
  expect(scheduleOf(form({ preset: "weekly", days: [5, 1] }))).toEqual({ schedule: { at: "09:00", days: [1, 5] } });
  expect(scheduleOf(form({ preset: "weekly", days: [0, 1, 2, 3, 4, 5, 6] }))).toEqual({ schedule: { at: "09:00" } });
  expect(scheduleOf(form({ preset: "hourly", hours: "3" }))).toEqual({ schedule: { every: 180 } });
  expect(scheduleOf(form({ preset: "weekly", days: [] }))).toEqual({ error: "Pick at least one day." });
  expect(scheduleOf(form({ preset: "hourly", hours: "0" }))).toHaveProperty("error");
  expect(scheduleOf(form({ preset: "hourly", hours: "1.5" }))).toHaveProperty("error");
  expect(scheduleOf(form({ preset: "daily", at: "" }))).toEqual({ error: "Pick a time, such as 09:00." });
});

test("custom cron: the supported subset parses, the rest says why it cannot run", () => {
  expect(parseCron("30 9 * * 1-5")).toEqual({ schedule: { at: "09:30", days: [1, 2, 3, 4, 5] } });
  expect(parseCron("0 18 * * fri-mon")).toEqual({ schedule: { at: "18:00", days: [0, 1, 5, 6] } });
  expect(parseCron("5 7 * * 0,7")).toEqual({ schedule: { at: "07:05", days: [0] } });
  expect(parseCron("0 8 * * *")).toEqual({ schedule: { at: "08:00" } });
  expect(parseCron(" */30  * * * * ")).toEqual({ schedule: { every: 30 } });
  expect(parseCron("0 */2 * * *")).toEqual({ schedule: { every: 120 } });
  expect(parseCron("0 * * * *")).toEqual({ schedule: { every: 60 } });
  const err = (e: string) => { const r = parseCron(e); return "error" in r ? r.error : "parsed"; };
  expect(err("*/5 * * * *")).toContain("at most every 15 minutes");
  expect(err("0 9 * *")).toContain("5 fields");
  expect(err("")).toContain("got 0");
  expect(err("0 9 1 * *")).toContain("Day of month and month must be *");
  expect(err("61 9 * * *")).toContain("Minute must be 0-59");
  expect(err("0 9-17 * * *")).toContain("hour 0-23");
  expect(err("0 9 * * funday")).toContain("Weekday must be");
  expect(err("0 9 * * 1-2-3")).toContain("Weekday must be");
  expect(scheduleOf(form({ preset: "custom", cron: "  " }))).toHaveProperty("error");
});

test("the summary reads as a sentence in the owner's zone", () => {
  expect(scheduleSummary({ at: "09:00", days: [1, 2, 3, 4, 5] }, TZ)).toBe("Runs every weekday at 09:00, your time (Asia/Jakarta).");
  expect(scheduleSummary({ at: "09:00" }, TZ)).toBe("Runs every day at 09:00, your time (Asia/Jakarta).");
  expect(scheduleSummary({ at: "10:00", days: [0, 6] }, TZ)).toBe("Runs every weekend day at 10:00, your time (Asia/Jakarta).");
  expect(scheduleSummary({ at: "10:00", days: [1] }, TZ)).toBe("Runs every Monday at 10:00, your time (Asia/Jakarta).");
  expect(scheduleSummary({ at: "10:00", days: [1, 3, 5] }, TZ)).toBe("Runs every Mon, Wed and Fri at 10:00, your time (Asia/Jakarta).");
  expect(scheduleSummary({ every: 60 }, TZ)).toBe("Runs every hour, counted from when the job is created.");
  expect(scheduleSummary({ every: 180 }, TZ)).toBe("Runs every 3 hours, counted from when the job is created.");
  expect(scheduleSummary({ every: 45 }, TZ)).toBe("Runs every 45 minutes, counted from when the job is created.");
});

test("the next three runs follow the host's maths: weekdays skip the weekend, intervals add up", () => {
  const at = (s: Parameters<typeof nextRuns>[0]) => nextRuns(s, TZ, new Date(NOW)).map((d) => fmtRun(d, TZ));
  // Friday 10:00 now: 09:00 has passed today, so Monday, Tuesday, Wednesday.
  expect(at({ at: "09:00", days: [1, 2, 3, 4, 5] })).toEqual(["Mon 7 Dec, 09:00", "Tue 8 Dec, 09:00", "Wed 9 Dec, 09:00"]);
  expect(at({ at: "11:00" })).toEqual(["Fri 4 Dec, 11:00", "Sat 5 Dec, 11:00", "Sun 6 Dec, 11:00"]);
  expect(at({ every: 90 })).toEqual(["Fri 4 Dec, 11:30", "Fri 4 Dec, 13:00", "Fri 4 Dec, 14:30"]);
  expect(nextRuns({ at: "09:00" }, "UTC", new Date(NOW), 5)).toHaveLength(5);
});

test("validation names every bad field; Create says the first reason", () => {
  expect(validateForm(form())).toEqual({});
  const e = validateForm({ ...EMPTY_FORM, preset: "custom", cron: "bad", maxRuns: "0", usdPerDay: "", failPause: "2.5" });
  expect(Object.keys(e)).toEqual(["agent", "brief", "when", "maxRuns", "usdPerDay", "failPause"]);
  expect(e.maxRuns).toBe("From 1 to 500 runs.");
  expect(e.usdPerDay).toBe("Enter a number from 0.01 to 100.");
  expect(e.failPause).toBe("Use a whole number.");
  expect(blockedReason(e)).toBe("Choose an agent.");
  expect(blockedReason({ when: "x" })).toBe("Fix the schedule.");
  expect(blockedReason({})).toBeNull();
  expect(validateForm(form({ brief: "x".repeat(2001) })).brief).toContain("2001 of 2000");
  expect(validateForm(form({ type: "loop", gap: "0" })).gap).toContain("at least 1");
  // A loop ignores a broken schedule draft.
  expect(validateForm(form({ type: "loop", preset: "custom", cron: "nope" }))).toEqual({});
  expect(limitError("expiresDays", "91")).toBe("From 1 to 90 days.");
  expect(limitError("usdPerDay", "2.5")).toBeNull();
});

test("the body carries the browser's zone, the loop, the caps and the expiry", () => {
  const b = jobBody(form({ preset: "weekdays", at: "08:30", brief: "  b  " }), TZ, NOW) as Record<string, unknown>;
  expect(b.schedule).toEqual({ at: "08:30", days: [1, 2, 3, 4, 5], tz: TZ });
  expect(b.brief).toBe("b");
  expect(b.caps).toEqual({ maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 });
  expect(b.expiresAt).toBe(new Date(NOW + 7 * 86_400_000).toISOString());
  const loop = jobBody(form({ type: "loop", checkCmd: " bun test ", gap: "10" }), TZ, NOW) as Record<string, unknown>;
  expect(loop.loop).toEqual({ checkCmd: "bun test", gapMin: 10 });
  expect(loop.schedule).toBeUndefined();
  expect((jobBody(form({ type: "loop" }), TZ, NOW) as Record<string, unknown>).loop).toEqual({ gapMin: 5 });
  expect((jobBody(form({ preset: "custom", cron: "*/20 * * * *" }), TZ, NOW) as Record<string, unknown>).schedule).toEqual({ every: 20, tz: TZ });
});

test("server messages land on the field they name", () => {
  expect(serverField("caps.maxRuns is 600; the maximum is 500")).toBe("maxRuns");
  expect(serverField("caps.usdPerDay must be above 0; got 0")).toBe("usdPerDay");
  expect(serverField("schedule.every must be a whole number of at least 15 minutes; got 5")).toBe("when");
  expect(serverField("a schedule job needs a schedule")).toBe("when");
  expect(serverField("brief is required")).toBe("brief");
  expect(serverField("loop.checkCmd is owner-only: ...")).toBe("checkCmd");
  expect(serverField("expiresAt is more than 90 days away")).toBe("expiresDays");
  expect(serverField("agent must be an agent name; got \"\"")).toBe("agent");
  expect(serverField("Could not change the job: disk full")).toBeNull();
});

test("limits: one-line summary, worst-case cost, and steppers that clamp", () => {
  expect(limitsSummary(EMPTY_FORM)).toBe("20 runs · 30 min/run · $1/day · pause after 2 failures");
  expect(limitsSummary({ ...EMPTY_FORM, failPause: "1" })).toContain("pause after 1 failure");
  expect(worstCase(EMPTY_FORM)).toBe(7);
  expect(worstCase({ ...EMPTY_FORM, usdPerDay: "" })).toBeNull();
  const usd = { min: 0.01, max: 100, step: 0.5 };
  expect(stepValue("1", 1, usd)).toBe("1.5");
  expect(stepValue("0.4", -1, usd)).toBe("0.01");
  expect(stepValue("99.9", 1, usd)).toBe("100");
  expect(stepValue("", 1, { min: 1, max: 500, step: 1 })).toBe("1");
  expect(stepValue("30", 1, { min: 1, max: 240, step: 5 })).toBe("35");
});

test("dirty only when something changed from the start", () => {
  expect(isDirty(EMPTY_FORM, EMPTY_FORM)).toBe(false);
  expect(isDirty({ ...EMPTY_FORM, brief: "x" }, EMPTY_FORM)).toBe(true);
  expect(isDirty({ ...EMPTY_FORM, days: [1] }, { ...EMPTY_FORM })).toBe(false);
});

test("pickers: projects your jobs use come first, search matches every word", () => {
  const p = (name: string) => ({ cwd: `/w/${name}`, path_display: `~/w/${name}`, name, manager: false, root: `/w/${name}` });
  const opts = projectOptions([p("a"), p("b"), p("c"), p("d"), p("e"), p("f")], ["/w/e"]);
  expect(opts.map((o) => o.label)).toEqual(["e", "a", "b", "c", "d", "f"]);
  expect(opts.map((o) => o.group)).toEqual(["Recent", "Recent", "Recent", "Recent", "Recent", "All projects"]);
  expect(filterOptions(opts, "w/ C").map((o) => o.label)).toEqual(["c"]);
  expect(filterOptions(opts, "")).toHaveLength(6);
});

test("a picker's list opens under its field when it fits, above only when that has more room, and never past the window", () => {
  const view = { top: 0, bottom: 1000 };
  const at = (top: number) => ({ top, bottom: top + 44 });
  expect(placePanel(at(200), view, 330)).toEqual({ side: "down", top: 248, maxHeight: 744 }); // as before: 4 px under the field
  expect(placePanel(at(746), view, 330)).toEqual({ side: "up", top: 412, maxHeight: 734 }); // ends 4 px above the field
  expect(placePanel(at(300), { top: 0, bottom: 600 }, 330)).toEqual({ side: "up", top: 8, maxHeight: 288 }); // fits on neither side: the roomier one, scrolling inside
  expect(placePanel(at(200), { top: 0, bottom: 500 }, 330)).toMatchObject({ side: "down", maxHeight: 244 });
  // A phone with its keyboard open over the field: the search field, at the panel's top, is still on the visible part.
  const phone = placePanel(at(600), { top: 0, bottom: 450 }, 330);
  expect(phone).toEqual({ side: "up", top: 112, maxHeight: 434 });
  // Filtering makes the list shorter: it stays above, at its field.
  expect(placePanel(at(746), view, 90, "up")).toMatchObject({ side: "up", top: 652 });
});

test("When shows the summary and next runs, or the cron error inline", () => {
  const html = (f: JobForm, errors = {}) => renderToStaticMarkup(createElement(WhenSection, { f, set: () => {}, errors, tz: TZ, now: NOW }));
  const ok = html(form());
  expect(ok).toContain("Runs every weekday at 09:00, your time (Asia/Jakarta).");
  expect(ok).toContain("Mon 7 Dec, 09:00");
  expect(ok).toContain('role="radiogroup"');
  const custom = form({ preset: "custom", cron: "*/5 * * * *" }), errors = { when: "Runs at most every 15 minutes; */5 is too often." };
  expect(html(custom, errors)).not.toContain("Next runs");
  const bad = advanced(custom, true, errors);
  expect(bad).toContain("too often");
  expect(bad).toContain('aria-invalid="true"');
  expect(advanced(form({ type: "loop" }))).toContain("the loop stops only at its max runs");
});

const advanced = (f: JobForm, open = true, errors = {}) => renderToStaticMarkup(createElement(AdvancedSection, { f, set: () => {}, errors, open, onToggle: () => {} }));

test("F16: three steps in plain words; cron, loop and limits are folded under Advanced", () => {
  const part = { f: form(), set: () => {}, errors: {} };
  const steps = renderToStaticMarkup(createElement("div", null,
    createElement(WhatSection, { ...part, submitHint: "creates the job" }), createElement(WhoSection, { ...part, agents: [], projects: [], loading: false }), createElement(WhenSection, { ...part, tz: TZ, now: NOW })));
  expect([...steps.matchAll(/<h3[^>]*><span[^>]*>(\d)<\/span>(\w+)/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["1 What", "2 Who", "3 When"]);
  expect(steps).not.toMatch(/cron|loop|limit/i);
  const folded = advanced(form(), false);
  expect(folded).toContain('aria-expanded="false"');
  expect(folded).toMatch(/id="job-advanced" hidden=""/);
  for (const word of ["Cron line", "Loop", "Limits"]) expect(folded).toContain(word);
  // Nothing set there is hidden from the owner: a problem is named on the fold, and When says where its times come from.
  expect(advanced(form({ preset: "custom" }), false, { when: "bad" })).toContain("Needs a fix");
  expect(renderToStaticMarkup(createElement(WhenSection, { ...part, f: form({ preset: "custom" }), tz: TZ, now: NOW }))).toContain("cron line under Advanced");
  expect([wayOf(form()), wayOf(form({ preset: "custom" })), wayOf(form({ type: "loop", preset: "custom" }))]).toEqual(["times", "cron", "loop"]);
  expect(["when", "gap", "maxRuns", "brief"].map((k) => inAdvanced(k as never, form({ preset: "custom" })))).toEqual([true, true, true, false]);
  expect(inAdvanced("when", form())).toBe(false);
});

test("a Telegram job: no agent, no run time or spend; the body is the text and the schedule", () => {
  const ex = exampleJobs().find((x) => x.title === "Send me a message every hour")!;
  const f: JobForm = { ...EMPTY_FORM, project: "/work/app", ...ex.form };
  expect(f.type).toBe("telegram");
  expect(validateForm(f)).toEqual({});
  const body = jobBody(f, TZ, NOW);
  expect(body).toMatchObject({ type: "telegram", project: "/work/app", brief: ex.form.brief, schedule: { every: 60, tz: TZ } });
  expect(body).not.toHaveProperty("agent");
  expect(body).not.toHaveProperty("loop");
  // Limits the Telegram kind hides are not checked, so a bad one cannot block Create.
  expect(validateForm({ ...f, usdPerDay: "abc", maxRuntimeMin: "0" })).toEqual({});
  expect(validateForm({ ...f, maxRuns: "0" })).toHaveProperty("maxRuns");
  expect(validateForm({ ...f, brief: " " }).brief).toBe("Write the message to send.");
  expect(validateForm({ ...f, preset: "hourly", hours: "0" })).toHaveProperty("when");
  expect(validateForm({ ...f, project: "" })).toEqual({});
  expect(limitsSummary(f)).toContain("messages");
  // Edit fills the form from a telegram job and sends the text without an agent.
  const job = { id: "j9", type: "telegram", agent: "", project: "/work/app", brief: "Stand up", schedule: { every: 60 }, caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, status: "active", expiresAt: new Date(NOW + 7 * 86_400_000).toISOString() } as unknown as Job;
  const start = formOf(job, NOW);
  expect(start).toMatchObject({ type: "telegram", brief: "Stand up", preset: "hourly", hours: "1" });
  expect(editBody({ ...start, brief: "Drink water" }, start, job, TZ, NOW)).toEqual({ project: "/work/app", brief: "Drink water", caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 } });
});

test("the empty state is the sentence box with three examples, without agent words", () => {
  const html = renderToStaticMarkup(createElement(JobsEmpty, { canWrite: true, onRead: () => {} }));
  expect(html).toContain("What do you want, and when?");
  expect(html.match(/<button/g)).toHaveLength(4);
  expect(html).not.toMatch(/agent|cron/i);
  expect(renderToStaticMarkup(createElement(JobsEmpty, { canWrite: false, onRead: () => {} }))).not.toContain("<button");
});

test("Edit fills the form from the job: the closest preset, the caps and the days left", () => {
  const job = (over: object) => ({ id: "j1", type: "schedule", agent: "coder", project: "/w/a", brief: "b", caps: { maxRuns: 9, maxRuntimeMin: 45, usdPerDay: 2.5, failPause: 3 },
    expiresAt: new Date(NOW + 2.5 * 86_400_000).toISOString(), status: "active", runs: 0, failStreak: 0, createdBy: "owner", createdAt: "", updatedAt: "", ...over }) as Parameters<typeof formOf>[0];
  const f = formOf(job({ schedule: { at: "09:00", days: [1, 2, 3, 4, 5], tz: TZ } }), NOW);
  expect(f).toMatchObject({ preset: "weekdays", at: "09:00", agent: "coder", maxRuns: "9", maxRuntimeMin: "45", usdPerDay: "2.5", failPause: "3", expiresDays: "3" });
  expect(formOf(job({ schedule: { at: "07:00", tz: TZ } }), NOW).preset).toBe("daily");
  expect(formOf(job({ schedule: { at: "07:00", days: [0, 6], tz: TZ } }), NOW)).toMatchObject({ preset: "weekly", days: [0, 6] });
  expect(formOf(job({ schedule: { every: 120, tz: TZ } }), NOW)).toMatchObject({ preset: "hourly", hours: "2" });
  expect(formOf(job({ schedule: { every: 45, tz: TZ } }), NOW)).toMatchObject({ preset: "custom", cron: "*/45 * * * *" });
  expect(formOf(job({ type: "loop", loop: { checkCmd: "bun test", gapMin: 4 } }), NOW)).toMatchObject({ type: "loop", checkCmd: "bun test", gap: "4" });
  // Round trip: an untouched edit form is valid and sends the same schedule back.
  const back = jobBody(f, TZ, NOW) as { schedule: unknown };
  expect(validateForm(f)).toEqual({});
  expect(back.schedule).toEqual({ at: "09:00", days: [1, 2, 3, 4, 5], tz: TZ });
});

test("close requests reach only the form that is open: X, then a reopen, does not close or prompt the new form", () => {
  const relay = closeRelay();
  const log: string[] = [];
  const sheetClose = () => log.push("closed");
  // Open, clean form: X closes at once.
  let detach = relay.attach(() => sheetClose());
  relay.request(sheetClose);
  detach();
  expect(log).toEqual(["closed"]);
  // Reopen: nothing happens until the owner asks again (the old request does not replay).
  detach = relay.attach(() => log.push("prompt"));
  expect(log).toEqual(["closed"]);
  relay.request(sheetClose);
  expect(log).toEqual(["closed", "prompt"]);
  // A stale detach from the first form never removes the second form's handler.
  const stale = relay.attach(() => log.push("first"));
  relay.attach(() => log.push("second"));
  stale();
  relay.request(sheetClose);
  expect(log.at(-1)).toBe("second");
  detach();
});

test("an edit sends the schedule and zone only when When changed, and the expiry when changed or lapsed", () => {
  const start = form({ preset: "weekdays", at: "09:00", expiresDays: "5" });
  const live = { status: "active" as const, expiresAt: new Date(NOW + 5 * 86_400_000).toISOString() };
  const words = editBody({ ...start, brief: "new words" }, start, live, TZ, NOW);
  expect(words.brief).toBe("new words");
  expect(words).not.toHaveProperty("schedule");
  expect(words).not.toHaveProperty("type");
  expect(words).not.toHaveProperty("expiresAt");
  expect(editBody({ ...start, at: "10:00" }, start, live, TZ, NOW).schedule).toEqual({ at: "10:00", days: [1, 2, 3, 4, 5], tz: TZ });
  expect(editBody({ ...start, expiresDays: "9" }, start, live, TZ, NOW).expiresAt).toBe(new Date(NOW + 9 * 86_400_000).toISOString());
  const expired = { status: "expired" as const, expiresAt: new Date(NOW - 1000).toISOString() };
  expect(editBody(start, start, expired, TZ, NOW).expiresAt).toBe(new Date(NOW + 5 * 86_400_000).toISOString());
});

test("the draft never keeps the check command", () => {
  const mem = new Map<string, string>();
  const g = globalThis as { sessionStorage?: unknown };
  const had = g.sessionStorage;
  g.sessionStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  try {
    saveDraft(form({ type: "loop", checkCmd: "secret-tool --token x" }));
    expect([...mem.values()].join()).not.toContain("secret-tool");
    expect(loadDraft()).toMatchObject({ type: "loop", checkCmd: "", brief: "Review open PRs" });
  } finally {
    g.sessionStorage = had;
  }
});

test("Run now says when it has to wait: host down, budget paused, or the job's own daily limit", () => {
  const job = { spentToday: 0, caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 } };
  expect(runWait("up", "ok", job)).toBeNull();
  expect(runWait("down", "ok", job)).toBe("host");
  expect(runWait("stopped", undefined, job)).toBe("host");
  expect(runWait("up", "paused", job)).toBe("budget");
  expect(runWait("up", "runaway", job)).toBe("budget");
  expect(runWait("up", "ok", { ...job, spentToday: 1 })).toBe("cap");
  // Until both are known the toast stays neutral ("Run requested").
  expect(runWait("checking", "ok", job)).toBe("pending");
  expect(runWait("up", undefined, job, false)).toBe("pending");
});

test("no project: saved without one, the first choice of the menu, and Central's folder is not offered", () => {
  expect(validateForm(form({ project: "" }))).toEqual({});
  expect(validateForm(form({ type: "telegram", agent: "", project: "" }))).toEqual({});
  expect(jobBody(form({ project: "" }), TZ, NOW)).toMatchObject({ project: "" });
  const listed = [{ cwd: "/data/central", path_display: "/data/central", name: "central", manager: true, root: "/data/central", central: true }, { cwd: "/work/app", path_display: "~/work/app", name: "app", manager: false, root: "/work/app" }];
  expect(projectOptions(listed, ["/data/central"]).map((o) => o.value)).toEqual(["/work/app"]);
  const section = renderToStaticMarkup(createElement(WhoSection, { f: form({ project: "" }), set: () => {}, errors: {}, agents: [], projects: projectOptions(listed, []), loading: false }));
  expect(section).toContain("No project");
  expect(section).toContain("Only needed when the work is in a project&#x27;s files.");
});
