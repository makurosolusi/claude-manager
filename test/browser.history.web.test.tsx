import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserHistory } from "../src/web/components/browser.history.tsx";
import { HistoryList, OutcomePill, problems, whenText, type Listed } from "../src/web/components/browser.history.list.tsx";
import { FailureCallout, failedStep, HistoryDetail } from "../src/web/components/browser.history.detail.tsx";
import { HistoryFiltersBar } from "../src/web/components/browser.history.filters.tsx";
import { HistorySteps } from "../src/web/components/browser.history.steps.tsx";
import { thumbUrl } from "../src/web/components/browser.history.timeline.tsx";
import { withQuery } from "../src/web/lib/api.client.ts";
import { trapTab } from "../src/web/lib/dialog.focus.ts";
import { byIds, dayGroups, dayLabel, filterCount, HISTORY_PAGE, historyQuery, NO_FILTERS, projectNames } from "../src/web/lib/browser.history.view.ts";
import { renderPage } from "../src/web/app.routes.tsx";
import type { StepRow } from "../src/server/browser.steps.ts";

// test-only values
const DAY = 24 * 3_600_000;
const NOW = new Date(2026, 0, 10, 15, 0, 0).getTime();
const T0 = new Date(2026, 0, 10, 12, 0, 0).getTime();
const managers = [
  { id: "m-1", callName: "parrot", agent: "manager", animal: "parrot", cwd: "/Users/someone/code/shop" },
  { id: "m-2", callName: "octopus", agent: "manager", animal: "octopus", cwd: "/Users/someone/code/cm" },
  { id: "m-3", callName: "goat", agent: "manager", animal: "goat", cwd: "/Users/someone/code/shop" },
];
const session: Listed = {
  id: "b-aaaa-1", agent: "manager", profile: "admin", by: "m-1", firstTs: T0, lastTs: T0 + 200_000, actions: 12, thumbs: 1,
  firstTarget: "127.0.0.1:5895/login", lastTarget: "example.com/pay", net: 0, pageErr: 0, loops: 0, outcome: "done", failure: null, durationMs: 200_000, live: false,
};
/** A row as it was saved before T-400: no by, no outcome fields beyond the required ones, no arg or to. */
const oldRow = { ...session, id: "b-old-9", by: undefined, firstTarget: "", lastTarget: "example.com", outcome: "stopped" as const };
const failure = { verb: "wait", arg: "--text Login", reason: "timeout", timeoutMs: 25_000, target: "127.0.0.1:5895/login" };
const step = (n: number, over: Partial<StepRow> = {}): StepRow =>
  ({ n, ts: T0 + n * 1000, session: "b-aaaa-1", agent: "manager", profile: "admin", target: "127.0.0.1:5895/", verb: "click", decision: "allow", result: "ok", ...over }) as StepRow;
const list = (sessions: Listed[], openId: string | null = null) => renderToStaticMarkup(<HistoryList sessions={sessions} managers={managers} openId={openId} onOpen={() => {}} now={NOW} />);

describe("day grouping", () => {
  test("sessions fall into Today, Yesterday and dated groups in list order", () => {
    const g = dayGroups([{ lastTs: T0 }, { lastTs: T0 - 3_600_000 }, { lastTs: T0 - DAY }, { lastTs: T0 - 5 * DAY }], NOW);
    expect(g.map((x) => [x.label, x.sessions.length])).toEqual([["Today", 2], ["Yesterday", 1], ["Mon, Jan 5", 1]]);
    expect(dayLabel(new Date(2025, 11, 30).getTime(), NOW)).toBe("Dec 30, 2025");
    expect(dayGroups([], NOW)).toEqual([]);
  });

  test("the list shows a heading per day", () => {
    const html = list([session, { ...session, id: "b-bbbb-2", lastTs: T0 - DAY }]);
    expect(html).toContain(">Today</h3>");
    expect(html).toContain(">Yesterday</h3>");
  });
});

describe("list rows", () => {
  test("a row shows the outcome pill, the driver, the first place, the step count and the duration; never an ok pill", () => {
    const html = list([session], "b-aaaa-1");
    expect(html).toContain('data-outcome="done"');
    expect(html).toContain("Completed");
    expect(html).toContain('data-animal="parrot"');
    expect(html).toContain("Parrot");
    expect(html).toContain("· shop");
    expect(html).toContain("This computer (port 5895)/login");
    expect(html).not.toContain("127.0.0.1");
    expect(html).toContain("12 steps · 3m");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-label="Parrot, Completed, This computer (port 5895)/login, 12 steps, 3m"');
    expect(html).not.toMatch(/>ok</);
    expect(html).toContain("min-h-11");
  });

  test("each outcome has its own pill", () => {
    const pill = (o: Listed["outcome"]) => renderToStaticMarkup(<OutcomePill outcome={o} />);
    expect(pill("done")).toContain("Completed");
    expect(pill("failed")).toContain("Failed");
    expect(pill("failed")).toContain("tone-danger");
    expect(pill("stopped")).toContain("Stopped");
    expect(pill("open")).toContain("Open now");
    expect(pill("open")).toContain('data-act="web"');
    for (const [o, icon] of [["done", "lucide-circle-check"], ["failed", "lucide-circle-alert"], ["stopped", "lucide-circle-slash"]] as const) {
      expect(pill(o)).toContain(icon);
      expect(pill(o)).not.toContain("data-act=");
    }
  });

  test("an old row without by, first place or the new fields still reads: the persona name and the last place", () => {
    const html = list([oldRow]);
    expect(html).toContain("Stopped");
    expect(html).toContain("example.com");
    expect(html).not.toContain("data-animal");
    expect(html).not.toContain("undefined");
  });

  test("what went wrong shows under the row", () => {
    expect(list([{ ...session, net: 2, pageErr: 1, loops: 3 }])).toContain("2 failed requests · 1 page error · loop stopped 3×");
    expect(problems(session)).toEqual([]);
    expect(whenText(T0)).toMatch(/^Jan 10, /);
  });
});

describe("detail", () => {
  test("a failed session opens with the failure callout on top, then the steps loading; Back and the phone sheet are there", () => {
    const html = renderToStaticMarkup(<HistoryDetail session={{ ...session, outcome: "failed", failure }} managers={managers} onBack={() => {}} />);
    expect(html).toContain('aria-label="Why it failed"');
    expect(html).toContain("Failed: Timed out after 25 s");
    expect(html).toContain("Waited for text &#x27;Login&#x27; — timed out after 25 s");
    expect(html).toContain("on This computer (port 5895)/login");
    expect(html.indexOf("Why it failed")).toBeLessThan(html.indexOf("Loading the steps"));
    expect(html).toContain("Back to sessions");
    expect(html).toContain("max-lg:fixed max-lg:inset-0");
  });

  test("on a phone the sheet is a modal dialog that can take focus; beside the list it is a plain region", () => {
    const render = () => renderToStaticMarkup(<HistoryDetail session={session} managers={managers} onBack={() => {}} />);
    expect(render()).not.toContain('role="dialog"');
    const had = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
    Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: (q: string) => ({ matches: q.includes("64rem") }) });
    try {
      expect(render()).toContain('role="dialog" aria-modal="true" tabindex="-1"');
    } finally {
      if (had) Object.defineProperty(globalThis, "matchMedia", had);
      else delete (globalThis as { matchMedia?: unknown }).matchMedia;
    }
  });

  test("the sheet's focus trap: Tab past the last stop wraps to the first, Shift+Tab before the first to the last, focus outside comes back", () => {
    // test-only stand-ins for the sheet and its buttons (no DOM in these tests)
    const focused: string[] = [];
    const stop = (name: string) => ({ name, focus: () => void focused.push(name) }) as unknown as HTMLElement;
    const [back, pic, outside] = [stop("back"), stop("pic"), stop("row")];
    const box = { querySelectorAll: () => [back, pic], contains: (el: unknown) => el === back || el === pic || el === box, focus: () => void focused.push("box") } as unknown as HTMLElement;
    const press = (active: unknown, shiftKey = false, key = "Tab") => {
      let prevented = false;
      trapTab(box, { key, shiftKey, preventDefault: () => void (prevented = true) }, active as Element);
      return prevented;
    };
    expect(press(pic)).toBe(true);
    expect(press(back, true)).toBe(true);
    expect(press(box, true)).toBe(true);
    expect(press(outside)).toBe(true);
    expect(focused).toEqual(["back", "pic", "pic", "back"]);
    expect(press(back)).toBe(false);
    expect(press(pic, true)).toBe(false);
    expect(press(pic, false, "Enter")).toBe(false);
    expect(focused).toHaveLength(4);
  });

  test("a summary is a stop of the trap: Tab past the last button wraps through it", () => {
    // test-only stand-ins; querySelectorAll matches by tag name against the trap's own selector
    const focused: string[] = [];
    const stop = (tag: string) => ({ tag, focus: () => void focused.push(tag) });
    const stops = [stop("summary"), stop("button")];
    const box = {
      querySelectorAll: (selector: string) => stops.filter((s) => selector.split(", ").some((part) => part.split(/[:[]/)[0] === s.tag)),
      contains: () => true,
    } as unknown as HTMLElement;
    const press = (active: unknown, shiftKey = false) => trapTab(box, { key: "Tab", shiftKey, preventDefault() {} }, active as Element);
    press(stops[1]);
    press(stops[0], true);
    expect(focused).toEqual(["summary", "button"]);
  });

  test("a completed session has no callout", () => {
    expect(renderToStaticMarkup(<HistoryDetail session={session} managers={managers} onBack={() => {}} />)).not.toContain("Why it failed");
  });

  test("the callout uses the saved row once loaded, so a refusal reads as one", () => {
    const rows = [step(1), step(2, { result: "denied", reason: "paused" }), step(3, { verb: "close" })];
    expect(failedStep(failure, rows)).toMatchObject({ n: 2, result: "denied" });
    expect(failedStep(failure, undefined)).toMatchObject({ verb: "wait", result: "error" });
    expect(renderToStaticMarkup(<FailureCallout step={failedStep(failure, rows)} />)).toContain("Failed: Held: you had control");
  });

  test("the timeline reads steps as sentences, oldest first, with a picture button where one was saved", () => {
    const rows = [step(1, { verb: "open", to: "127.0.0.1:5895/login", thumb: "1700000000000.jpg" }), step(2, { arg: "Sign in" }), step(3, { verb: "wait", result: "error", reason: "timeout", arg: "--text Login", timeoutMs: 25_000 })];
    const html = renderToStaticMarkup(<HistorySteps rows={rows} />);
    expect(html.indexOf("Opened This computer (port 5895)/login")).toBeLessThan(html.indexOf("Clicked &#x27;Sign in&#x27;"));
    expect(html).toContain("Waited for text &#x27;Login&#x27; — timed out after 25 s");
    expect(html).toContain('aria-label="Open the page after: Opened This computer (port 5895)/login"');
    expect(html.match(/Open the page after/g)).toHaveLength(1);
    expect(html).toContain('data-result="error"');
    expect(renderToStaticMarkup(<HistorySteps rows={[]} />)).toContain("This session saved no steps.");
    expect(thumbUrl("b-aaaa-1", "1700000000000.jpg")).toBe("/api/browser/history/b-aaaa-1/thumbs/1700000000000.jpg");
  });
});

describe("filters", () => {
  test("Manager sends that manager's id as by; Project sends every manager of the project; Outcome sends outcome", () => {
    const url = (f: Partial<typeof NO_FILTERS>) => withQuery("/api/browser/history", historyQuery({ ...NO_FILTERS, ...f }, 0, managers));
    expect(url({})).toBe(`/api/browser/history?limit=${HISTORY_PAGE}&offset=0`);
    expect(url({ manager: "m-2" })).toBe(`/api/browser/history?by=m-2&limit=${HISTORY_PAGE}&offset=0`);
    expect(url({ project: "shop" })).toBe(`/api/browser/history?by=m-1%2Cm-3&limit=${HISTORY_PAGE}&offset=0`);
    expect(url({ project: "shop", manager: "m-3" })).toContain("by=m-3&");
    expect(url({ outcome: "failed" })).toBe(`/api/browser/history?outcome=failed&limit=${HISTORY_PAGE}&offset=0`);
    expect(byIds({ manager: "", project: "gone" }, managers)).toEqual([]);
    expect(projectNames(managers)).toEqual(["cm", "shop"]);
    expect(filterCount({ ...NO_FILTERS, outcome: "open", project: "cm" })).toBe(2);
  });

  test("day boxes cover whole days and the page sets the offset", () => {
    const q = historyQuery({ ...NO_FILTERS, from: "2026-01-10", to: "2026-01-10" }, 2, managers);
    expect((q.to as number) - (q.from as number)).toBe(DAY - 1);
    expect(q.offset).toBe(2 * HISTORY_PAGE);
  });

  test("the bar offers the managers by call name and project, the projects, every outcome, and a phone Filters (n) button", () => {
    const html = renderToStaticMarkup(<HistoryFiltersBar value={{ ...NO_FILTERS, outcome: "failed" }} onChange={() => {}} managers={managers} />);
    expect(html).toContain('aria-label="Manager"');
    expect(html).toContain(">Parrot · shop</option>");
    expect(html).toContain('aria-label="Project"');
    expect(html).toContain(">cm</option>");
    for (const word of ["All", "Completed", "Failed", "Stopped", "Open now"]) expect(html).toContain(`>${word}</button>`);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Failed</);
    expect(html).toContain("Filters (1)");
    expect(html).toContain('aria-expanded="false"');
  });

  test("picking a project narrows the manager list to it", () => {
    const html = renderToStaticMarkup(<HistoryFiltersBar value={{ ...NO_FILTERS, project: "cm" }} onChange={() => {}} managers={managers} />);
    expect(html).toContain("Octopus · cm");
    expect(html).not.toContain("Parrot · shop</option>");
  });
});

describe("History tab", () => {
  test("first render is a loading skeleton under the filters", () => {
    const html = renderToStaticMarkup(<BrowserHistory managers={managers} now={NOW} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading the history");
    expect(html).toContain('role="search"');
  });

  test("the Browser page has a History tab beside Live", async () => {
    const page = () => renderPage({ path: "/browser", params: new URLSearchParams() }, { since: "", range: "30d", dataVersion: 0 });
    await (page() as unknown as { type: { preload(): Promise<void> } }).type.preload();
    const html = renderToStaticMarkup(page() as never);
    expect(html).toContain('id="browser-tab-history"');
    expect(html).toContain('id="browser-tab-live"');
  });
});
