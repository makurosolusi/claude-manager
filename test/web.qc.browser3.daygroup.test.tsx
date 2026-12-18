import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HistoryList, type Listed } from "../src/web/components/browser.history.list.tsx";

// QC T-400 (qc-11): History rows are sorted and grouped by the session's LAST activity
// (src/browser/browser.history.ts:137 sorts by lastTs; src/web/lib/browser.history.view.ts:49 "last activity fell on one local day"),
// but every row prints the START clock (src/web/components/browser.history.list.tsx:63 `clock(s.firstTs)`).
// Seen live: rows read 20:07:09, 20:07:04, 20:10:46, 20:10:56, 20:06:50, 20:06:40 under one TODAY, out of order.
// And a session that began 23:50 yesterday and ended 00:10 sits under "Today" with the clock "23:50".
// Expected: the clock and the day group agree (group by firstTs, or print the end time).
const NOW = new Date(2026, 0, 10, 9, 0, 0).getTime();
const first = new Date(2026, 0, 9, 23, 50, 0).getTime();
const last = new Date(2026, 0, 10, 0, 10, 0).getTime();
const s: Listed = {
  id: "b-aaaa-1", agent: "manager", profile: "admin", by: undefined, firstTs: first, lastTs: last, actions: 3, thumbs: 0,
  firstTarget: "example.com", lastTarget: "example.com", net: 0, pageErr: 0, loops: 0, outcome: "done", failure: null, durationMs: last - first, live: false,
};

test("a row's clock belongs to the day group it sits in", () => {
  const html = renderToStaticMarkup(<HistoryList sessions={[s]} managers={[]} openId={null} onOpen={() => {}} now={NOW} />);
  const hms = (t: number) => new Date(t).toTimeString().slice(0, 8);
  const shows = html.includes(hms(first)) ? first : html.includes(hms(last)) ? last : null;
  expect(shows).not.toBeNull();
  const group = html.includes('aria-label="Yesterday"') ? "Yesterday" : "Today";
  expect(group).toBe(shows === first ? "Yesterday" : "Today");
});
