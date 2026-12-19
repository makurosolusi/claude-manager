import { afterEach, describe, expect, test } from "bun:test";
import type { Step } from "../src/board/board.types.ts";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";
import type { JobRun, JobView } from "../src/web/lib/jobs.client.ts";
import { NEXT_UP_DISMISS_KEY, nextUp, readDismissed, writeDismissed, type NextInputs } from "../src/web/lib/overview.suggest.ts";
import type { Reminder } from "../src/web/lib/reminders.client.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-19T10:00:00Z");
const reminder = (id: string, due: string, over: Partial<Reminder> = {}): Reminder => ({ id, text: `Call ${id}`, due, scope: "global", author: "owner", status: "open", createdAt: due, updatedAt: due, ...over } as Reminder);
const job = (id: string): JobView => ({ id, brief: `Brief ${id}` } as JobView);
const run = (jobId: string, status: JobRun["status"], startedAt = "2026-12-19T09:00:00Z"): JobRun => ({ id: `r-${jobId}`, jobId, n: 1, managerId: "m1", startedAt, status });
const browser = (id: string, attention: string | null): BrowserSession => ({ id, attention, control: "agent", headed: false, startedBy: "agent", attached: false, createdAt: NOW - 1000, owner: { agent: "parrot" } } as unknown as BrowserSession);
const inputs = (over: Partial<NextInputs> = {}): NextInputs => ({
  now: NOW, reminders: [], jobs: [], lastRun: () => undefined, steps: [], approvals: 0, browsers: [], taskHref: (id) => `#/tasks?task=${id}`, ...over,
});

describe("nextUp rules", () => {
  test("nothing pending gives nothing", () => {
    expect(nextUp(inputs())).toEqual([]);
  });
  test("an overdue reminder offers Done and Snooze 1h; a future or next-session one is left out", () => {
    const items = nextUp(inputs({ reminders: [reminder("r1", "2026-12-19T09:00:00Z"), reminder("r2", "2026-12-19T11:00:00Z"), reminder("r3", "next-session")] }));
    expect(items).toHaveLength(1);
    expect(items[0]!.text).toBe("Due: Call r1");
    expect(items[0]!.actions.map((a) => a.label)).toEqual(["Done", "Snooze 1h"]);
    expect(items[0]!.actions[0]!.act).toEqual({ kind: "done", reminder: expect.objectContaining({ id: "r1" }) });
  });
  test("a job whose last run failed or timed out offers Run now and Open; an ok run is left out", () => {
    const runs: Record<string, JobRun> = { a: run("a", "failed"), b: run("b", "timeout"), c: run("c", "ok") };
    const items = nextUp(inputs({ jobs: [job("a"), job("b"), job("c")], lastRun: (id) => runs[id] }));
    expect(items.map((i) => i.text)).toEqual(["Job failed: Brief a", "Job timed out: Brief b"]);
    expect(items[0]!.actions.map((a) => a.label)).toEqual(["Run now", "Open"]);
    expect(items[0]!.actions[1]!.act).toEqual({ kind: "open", href: "#/jobs/a" });
    expect(items[0]!.tone).toBe("danger");
  });
  test("a task in review or blocked opens on the Tasks tab; doing and next are left out", () => {
    const steps: Step[] = [{ id: "s1", text: "T-1 Ship it", state: "review" }, { id: "s2", text: "Fix CI", state: "blocked", why: "no token" }, { id: "s3", text: "x", state: "doing" }, { id: "s4", text: "y", state: "next" }];
    const items = nextUp(inputs({ steps }));
    expect(items.map((i) => i.text)).toEqual(["Stuck: Fix CI", "Ready to check: Ship it"]);
    expect(items[0]!.detail).toBe("no token");
    expect(items[1]!.actions).toEqual([{ label: "Open", act: { kind: "open", href: "#/tasks?task=s1" } }]);
  });
  test("pending approvals and a browser that needs the owner open their pages", () => {
    const items = nextUp(inputs({ approvals: 2, browsers: [browser("b1", "Solve the captcha"), browser("b2", null)] }));
    expect(items.map((i) => i.text)).toEqual(["2 requests wait for your answer", "parrot's browser needs you"]);
    expect(items[0]!.actions[0]!.act).toEqual({ kind: "open", href: "#/managers" });
    expect(items[1]!.detail).toBe("Solve the captcha");
    expect(items[1]!.actions[0]!.act).toEqual({ kind: "open", href: "#/browser?session=b1" });
  });
  test("ranked by urgency: approval, browser, blocked, failed job, due reminder, review; oldest first within a rule", () => {
    const items = nextUp(inputs({
      approvals: 1,
      browsers: [browser("b1", "Log in")],
      steps: [{ id: "s1", text: "Review me", state: "review" }, { id: "s2", text: "Stuck one", state: "blocked" }],
      jobs: [job("a")], lastRun: (id) => (id === "a" ? run("a", "failed") : undefined),
      reminders: [reminder("late", "2026-12-19T09:30:00Z"), reminder("later", "2026-12-18T09:00:00Z")],
    }));
    expect(items.map((i) => i.key.split(":")[0])).toEqual(["approvals", "browser", "blocked", "job", "reminder", "reminder", "review"]);
    expect(items.filter((i) => i.key.startsWith("reminder")).map((i) => i.text)).toEqual(["Due: Call later", "Due: Call late"]);
  });
  test("a key changes with the thing: a new failed run or a new due time is a new suggestion", () => {
    const a = nextUp(inputs({ jobs: [job("a")], lastRun: () => run("a", "failed") }))[0]!.key;
    const b = nextUp(inputs({ jobs: [job("a")], lastRun: () => ({ ...run("a", "failed"), id: "r-next" }) }))[0]!.key;
    expect(a).not.toBe(b);
  });
});

describe("dismissed keys", () => {
  const g = globalThis as unknown as { sessionStorage?: unknown };
  const real = g.sessionStorage;
  afterEach(() => { g.sessionStorage = real; });
  test("are kept for the tab's session and read back", () => {
    const store = new Map<string, string>();
    g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    writeDismissed(new Set(["job:a:r1"]));
    expect(store.get(NEXT_UP_DISMISS_KEY)).toBe('["job:a:r1"]');
    expect([...readDismissed()]).toEqual(["job:a:r1"]);
  });
  test("a broken value reads as none dismissed", () => {
    g.sessionStorage = { getItem: () => "{oops", setItem: () => {} };
    expect(readDismissed().size).toBe(0);
  });
});
