import { afterEach, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PolicyResponse, SleepView } from "../src/server/policy.types.ts";
import { managerDecisionsLine } from "../src/web/components/policy.sleep.status.tsx";
import { PolicySleep } from "../src/web/components/policy.sleep.tsx";
import { SLEEP_SCOPE_HELP, SLEEP_SCOPE_TEXT } from "../src/web/components/policy.sleep.form.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { clockOf, defaultWake, sleepBanner, sleepBlocker, timeLeft, wakeChips } from "../src/web/lib/policy.status.ts";
import { fetchSleepReport, startSleep, wakeUp } from "../src/web/lib/policy.write.ts";

const NOW = new Date("2026-11-28T22:00:00");
const iso = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const counts = { decisions: 3, escalations: 1, queued: 2, continues: 4, managerDecisions: 5 };
const view = (state: SleepView["state"], over: Partial<SleepView> = {}): SleepView => ({
  state, since: iso(-1), until: iso(8), projectDir: "/work/acme", maxContinues: 10, counts, sessions: [], ...over,
});
const policy = (over: Partial<PolicyResponse> = {}): PolicyResponse => ({
  status: "enforced", reasons: [], rows: [], settings_path: "/s", hook_command: "x", hook_source: "binary", can_apply: true,
  installed_scopes: ["user"], warnings: [], audit_summary: [], sleep: null, etag: "e1",
  config: { enabled: true, protect: "ask", preset: "balanced", scope: "user", overrides: {} },
  ...over,
});

test("sleepBanner: null without a sleep; asleep, expired and ended variants", () => {
  expect(sleepBanner(null, false)).toBeNull();
  expect(sleepBanner(policy(), false)).toBeNull();
  const asleep = sleepBanner(policy({ sleep: view("asleep") }), false)!;
  expect(asleep).toMatchObject({ tone: "info", cta: { label: "Wake now", action: "wake", href: "#/policy" } });
  expect(asleep.text).toBe(`Sleeping until ${clockOf(iso(8))}. Agents keep working; anything that would ask you is saved for the morning report.`);
  expect(sleepBanner(policy({ sleep: view("expired") }), false)).toMatchObject({
    tone: "warning", text: "Sleep time is over, but agents still can't ask you until you wake.", cta: { label: "Wake now", action: "finish" },
  });
  const ended = sleepBanner(policy({ sleep: view("ended", { endedAt: iso(0) }) }), false)!;
  expect(ended.tone).toBe("success");
  expect(ended.text).toBe(`While you slept (${clockOf(iso(-1))}–${clockOf(iso(0))}): 3 decisions, 2 things saved for you.`);
  expect(ended.cta).toEqual({ label: "View report", action: "report", href: "#/policy?sleep=report" });
});

test("sleepBanner read-only: same text, no button, CLI hint for asleep and expired; the report link stays", () => {
  for (const state of ["asleep", "expired"] as const) {
    const b = sleepBanner(policy({ sleep: view(state) }), true)!;
    expect(b.cta).toBeNull();
    expect(b.hint).toBe("Run: claude-manager sleep off");
  }
  expect(sleepBanner(policy({ sleep: view("ended", { endedAt: iso(0) }) }), true)!.cta?.action).toBe("report");
});

const cfg = (c: object, over: Partial<PolicyResponse> = {}) =>
  policy({ config: { enabled: true, protect: "ask", preset: "balanced", scope: "user", overrides: {}, ...c }, ...over });

test("sleepBlocker: an off, missing or broken policy blocks; every preset and scope is fine", () => {
  expect(sleepBlocker(policy())).toBeNull();
  expect(sleepBlocker(policy({ can_apply: false }))).toContain("installed binary");
  expect(sleepBlocker(policy({ status: "not_set_up", config: null }))).toContain("Set up a policy");
  expect(sleepBlocker(policy({ status: "drift" }))).toContain("Repair the policy");
  expect(sleepBlocker(cfg({ enabled: false }, { status: "disabled" }))).toContain("Turn the policy on");
  for (const c of [{ preset: "autonomous" }, { scope: "project", projectDir: "/p" }]) expect(sleepBlocker(cfg(c))).toBeNull();
});

const render = (p: PolicyResponse, writable = true) =>
  renderToStaticMarkup(createElement(PolicySleep, { policy: p, writable, reportOpen: false, onDone: () => {}, onFailure: () => {} }));

/** The form's submit button. */
const submit = (html: string) => /<button[^>]* type="submit"[^>]*>([^<]*)<\/button>/.exec(html);
const isDisabled = (button: RegExpExecArray) => / disabled=""/.test(button[0]);

test("Autonomous: the plain start button is enabled, no Switch-to hint", () => {
  const html = render(cfg({ preset: "autonomous" }));
  const button = submit(html)!;
  expect(button[1]).toBe("Start sleep mode");
  expect(isDisabled(button)).toBe(false);
  expect(html).not.toContain("Switch to");
  expect(isDisabled(submit(render(policy({ can_apply: false })))!)).toBe(true); // the check itself can fail
});

test("read-only hides the start button", () => {
  const html = render(cfg({}), false);
  expect(submit(html)).toBeNull();
  expect(html).not.toContain("<form");
  expect(html).toContain("Sleep mode is off.");
});

test("before starting: plain copy, wake at 07:00 with quick chips, a preview of the night, extra rounds under Advanced", () => {
  const html = render(policy({ rows: [{ row: "coder", kind: "preset", cells: Object.fromEntries(["read", "edit", "test", "shell", "web", "agents", "git", "push", "mcp", "secrets", "control", "delete"].map((c) => [c, { decision: c === "push" ? "ask" : "allow", source: "preset" }])) } as never] })).replaceAll("&#x27;", "'");
  expect(html).toContain("While you're away, agents keep working. Anything that would ask you is skipped and saved for the morning report.");
  expect(html).toMatch(/type="time"[^>]*value="07:00"/);
  for (const chip of [">6 h<", ">8 h<", " 07:00</button>"]) expect(html).toContain(chip);
  expect(html).toContain("Your own session may read and edit files, use git and start agents without asking.");
  expect(html).toContain("Saved for you: anything set to Ask (push).");
  expect(html).toMatch(/<details[^>]*><summary[^>]*>Advanced<\/summary>[\s\S]*Keep going after a manager stops: up to[\s\S]*value="10"[\s\S]*more rounds/);
  expect(html).toContain("When a manager finishes, it is sent back to work this many times");
  expect(submit(html)![1]).toBe("Start sleep mode");
  expect(html).not.toMatch(/<dialog|Max extra turns/);
});

test("asleep: the card is a status with Wake now (primary) and View report, no form", () => {
  const html = render(policy({ sleep: view("asleep") }));
  expect(html).toContain(`Sleeping until ${clockOf(iso(8))} · 2 things saved for you`);
  expect(html).toMatch(/role="status"[^>]*>Sleeping until/);
  expect(html).toMatch(/<button[^>]*data-variant="default"[^>]*>Wake now<\/button>/);
  expect(html).toContain('href="#/policy?sleep=report"');
  expect(html).toContain(">View report</a>");
  expect(html).not.toContain("<form");
  const ro = render(policy({ sleep: view("asleep") }), false);
  expect(ro).not.toContain("Wake now");
  expect(ro).toContain("View report");
});

test("after waking: the manager decisions line says how many while you slept, singular for one", () => {
  expect(managerDecisionsLine(view("ended"))).toBe("5 manager decisions while you slept");
  expect(managerDecisionsLine(view("ended", { counts: { ...counts, managerDecisions: 1 } }))).toBe("1 manager decision while you slept");
  expect(render(policy({ sleep: view("ended", { endedAt: iso(0) }) }))).toContain("5 manager decisions while you slept · 0 sessions wrote a report");
});

test("after waking: an unread report shows with Mark as read, above the start form", () => {
  const html = render(policy({ sleep: view("ended", { endedAt: iso(0) }) }));
  expect(html).toContain(`While you slept (${clockOf(iso(-1))}–${clockOf(iso(0))}): 2 things saved for you`);
  expect(html).toContain(">Mark as read</button>");
  expect(html.indexOf("Mark as read")).toBeLessThan(html.indexOf("<form"));
});

test("wake chips: 6 h and 8 h from now, then the morning", () => {
  expect(wakeChips(new Date("2026-11-28T22:03:00"))).toEqual([
    { label: "6 h", value: "04:05" }, { label: "8 h", value: "06:05" }, { label: "Tomorrow 07:00", value: "07:00" },
  ]);
  expect(wakeChips(new Date("2026-11-29T01:00:00"))[2]).toEqual({ label: "Today 07:00", value: "07:00" });
});

test("timeLeft and defaultWake", () => {
  expect(timeLeft(iso(3.2), NOW.getTime())).toBe("3h 12m");
  expect(timeLeft(iso(0.25), NOW.getTime())).toBe("15m");
  expect(timeLeft(iso(-1), NOW.getTime())).toBe("under a minute");
  expect(defaultWake(new Date("2026-11-28T22:03:00"))).toBe("06:05");
});

type Call = { url: string; init: RequestInit };
const calls: Call[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls.length = 0;
  resetSession();
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === "/api/session") return Response.json({ token: "tok" });
    return Response.json({ etag: "e2", policy: {}, changes: [], sessions: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

test("startSleep sends PUT with confirm and If-Match; wakeUp sends DELETE", async () => {
  await startSleep({ until: "07:00", maxContinues: 5 }, "E1");
  await wakeUp("E2");
  const [put, del] = calls.filter((c) => c.url !== "/api/session");
  const hdr = (c: Call, k: string) => (c.init.headers as Record<string, string>)[k];
  expect([put!.init.method, put!.url, hdr(put!, "If-Match")]).toEqual(["PUT", "/api/policy/sleep", "E1"]);
  expect(JSON.parse(put!.init.body as string)).toEqual({ until: "07:00", maxContinues: 5, confirm: true });
  expect([del!.init.method, del!.url, hdr(del!, "If-Match"), del!.init.body]).toEqual(["DELETE", "/api/policy/sleep", "E2", undefined]);
});

test("the indirect-execution note sits under Advanced (no confirm dialog); the project-scope note only shows for All sessions", () => {
  const html = render(policy());
  // renderToStaticMarkup escapes the apostrophe in "night's".
  expect(html).toContain("The manager may edit and commit in this project; an edited build script, test or git hook could run commands indirectly — review the night&#x27;s commits when you wake.");
  expect(html.indexOf("Advanced")).toBeLessThan(html.indexOf("The manager may edit and commit"));
  expect(html).not.toContain("A project-scope policy moves to user scope for the night"); // managers only is the default
});

test("Apply to: Manager sessions only is preselected and recommended; All Claude sessions is the other choice", () => {
  const html = render(policy());
  expect(html).toContain("Apply to");
  expect(html).toContain(SLEEP_SCOPE_TEXT.managers[0]);
  expect(html).toContain(SLEEP_SCOPE_TEXT.all[0]);
  expect(html).toContain("recommended");
  expect(html).toContain(SLEEP_SCOPE_HELP.replace("'", "&#x27;"));
  const radios = [...html.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]);
  expect(radios).toHaveLength(2);
  expect(radios[0]).toContain("checked");
  expect(radios[1]).not.toContain("checked");
});

test("fetchSleepReport builds the query only from given params", async () => {
  await fetchSleepReport();
  await fetchSleepReport("2026-11-28T00:00:00.000Z", "sess-1");
  expect(calls.map((c) => c.url)).toEqual([
    "/api/policy/sleep/report",
    "/api/policy/sleep/report?since=2026-11-28T00%3A00%3A00.000Z&session=sess-1",
  ]);
});
