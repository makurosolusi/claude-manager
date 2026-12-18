import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserHistory, historyQuery, HISTORY_PAGE, knownValues, NO_FILTERS } from "../src/web/components/browser.history.tsx";
import { HistoryList, problems, whenText } from "../src/web/components/browser.history.list.tsx";
import { HistoryDetail } from "../src/web/components/browser.history.detail.tsx";
import { thumbUrl } from "../src/web/components/browser.history.timeline.tsx";
import { renderPage } from "../src/web/app.routes.tsx";

// test-only values
const T0 = Date.UTC(2026, 0, 10, 12, 0, 0);
const session = { id: "b-aaaa-1", agent: "writer", profile: "admin", firstTs: T0, lastTs: T0 + 5000, actions: 3, thumbs: 1, firstTarget: "example.com", lastTarget: "example.com/pay", net: 0, pageErr: 0, loops: 0, outcome: "done" as const, failure: null, result: "ok" as const, durationMs: 5000, live: false };

describe("thumbnail link", () => {
  test("the picture is served from the session's history route", () => {
    expect(thumbUrl("b-aaaa-1", "1700000000000.jpg")).toBe("/api/browser/history/b-aaaa-1/thumbs/1700000000000.jpg");
  });
});

describe("list", () => {
  test("a closed session shows agent, profile, last page and counts; a live one says open now", () => {
    const html = renderToStaticMarkup(<HistoryList sessions={[session, { ...session, id: "b-bbbb-2", live: true }]} openId="b-aaaa-1" onOpen={() => {}} />);
    expect(html).toContain("writer");
    expect(html).toContain("admin");
    expect(html).toContain("example.com/pay");
    expect(html).toContain("3 actions, 1 picture");
    expect(html).toContain("open now");
    expect(html).toContain('aria-pressed="true"');
  });

  test("a row carries the result chip, the duration, one date format and what went wrong", () => {
    const bad = { ...session, result: "error" as const, net: 2, pageErr: 1, loops: 3 };
    const html = renderToStaticMarkup(<HistoryList sessions={[bad]} openId={null} onOpen={() => {}} />);
    expect(html).toContain("Last action: error");
    expect(html).toContain("2 failed requests · 1 page error · loop stopped 3×");
    expect(html).toContain("5s");
    expect(html).toContain(whenText(session.lastTs));
    expect(whenText(session.lastTs)).toMatch(/^Jan 10, /); // fmtTime, not the browser's numeric date
    expect(problems(session)).toEqual([]);
    expect(renderToStaticMarkup(<HistoryList sessions={[session]} openId={null} onOpen={() => {}} />)).not.toContain("failed request");
  });
});

describe("detail", () => {
  test("a session opened shows who and when, a Back button below lg, and a loading steps view", () => {
    const html = renderToStaticMarkup(<HistoryDetail session={{ ...session, net: 1 }} onBack={() => {}} />);
    expect(html).toContain("Back to sessions");
    expect(html).toContain("lg:hidden");
    expect(html).toContain("1 failed request");
    expect(html).toContain("Loading the steps");
  });
});

describe("filters", () => {
  test("agent and profile suggest the values seen so far, each once, sorted; Open now filters the list", () => {
    expect(knownValues(["writer"], ["coder", "writer"])).toEqual(["coder", "writer"]);
    const html = renderToStaticMarkup(<BrowserHistory />);
    expect(html).toContain('list="history-agent"');
    expect(html).toContain('list="history-profile"');
    expect(html).toContain("Open now");
  });
});

describe("History tab", () => {
  test("first render is a loading placeholder with the agent, profile and date filters", () => {
    const html = renderToStaticMarkup(<BrowserHistory />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading the history");
    for (const label of ["Agent", "Profile", "From", "To"]) expect(html).toContain(label);
    expect(html).toContain('type="date"');
  });

  test("filters become query values; a day box covers the whole day; the page sets the offset", () => {
    const q = historyQuery({ agent: " writer ", profile: "admin", from: "2026-01-10", to: "2026-01-10" }, 2);
    expect(q).toMatchObject({ agent: "writer", profile: "admin", limit: HISTORY_PAGE, offset: 2 * HISTORY_PAGE });
    expect((q.to as number) - (q.from as number)).toBe(24 * 3_600_000 - 1);
    expect(historyQuery(NO_FILTERS, 0)).toMatchObject({ from: undefined, to: undefined, offset: 0 });
  });

  test("the Browser page has a History tab beside Live", () => {
    const html = renderToStaticMarkup(renderPage({ path: "/browser", params: new URLSearchParams() }, { since: "", range: "30d", dataVersion: 0 }) as never);
    expect(html).toContain('id="browser-tab-history"');
    expect(html).toContain("History");
    expect(html).toContain('id="browser-tab-live"');
  });
});
