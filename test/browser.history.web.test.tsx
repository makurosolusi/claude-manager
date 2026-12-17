import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LedgerRow } from "../src/browser/browser.ledger.ts";
import { BrowserHistory, HistoryList, historyQuery, HISTORY_PAGE, NO_FILTERS } from "../src/web/components/browser.history.tsx";
import { HistoryTimeline, thumbUrl } from "../src/web/components/browser.history.timeline.tsx";
import { renderPage } from "../src/web/app.routes.tsx";

// test-only values
const T0 = Date.UTC(2026, 0, 10, 12, 0, 0);
const row = (over: Partial<LedgerRow> = {}): LedgerRow => ({ ts: T0, session: "b-aaaa-1", agent: "writer", profile: "admin", target: "example.com/login", verb: "open", decision: "allow", result: "ok", ...over });
const session = { id: "b-aaaa-1", agent: "writer", profile: "admin", firstTs: T0, lastTs: T0 + 5000, actions: 3, thumbs: 1, lastTarget: "example.com/pay", live: false };

describe("timeline", () => {
  test("each action shows its verb, result and page; a navigation shows its thumbnail", () => {
    const html = renderToStaticMarkup(<HistoryTimeline rows={[row({ thumb: "1700000000000.jpg" }), row({ ts: T0 + 1, verb: "click", result: "error", reason: "exit-1", target: "" }), row({ ts: T0 + 2, verb: "fill", decision: "deny", result: "denied", reason: "paused" })]} />);
    expect(html).toContain("open");
    expect(html).toContain("example.com/login");
    // The picture needs the token, so it is fetched after mount; first paint is one grey box per thumbnail and never an unauthenticated <img>.
    expect(html.match(/animate-pulse/g)).toHaveLength(1);
    expect(thumbUrl("b-aaaa-1", "1700000000000.jpg")).toBe("/api/browser/history/b-aaaa-1/thumbs/1700000000000.jpg");
    expect(html).toContain("error");
    expect(html).toContain("exit-1");
    expect(html).toContain("refused");
    expect(html).toContain("paused");
    expect(html).not.toContain("<img");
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
