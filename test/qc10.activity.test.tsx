import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReminderChangeItem } from "../src/web/components/reminder.history.tsx";
import type { HistoryLine } from "../src/reminders/reminder.types.ts";

// QC batch 10 (main 414c93d4), T-592 Phase 3, run in a real browser on an isolated dashboard. Each test pins one measured failure and
// fails on purpose until the product is fixed.

// FAIL Activity > All at 280 px with a reminder whose text is one long unbroken word (200 "U"): the row's text span (the id is its title) has no
// break-words, the page scrolls sideways (documentElement.scrollWidth 2067 / 280). The same row is used by the Reminders source.
// Every other text line in the row (the change lines) already has `break-words`.
test("a reminder change row wraps a long unbroken text instead of widening the page", () => {
  const text = "U".repeat(200);
  const h: HistoryLine = {
    at: "2026-12-14T00:48:38.145Z", by: "owner", op: "add", id: "r3",
    after: { id: "r3", text, due: "2026-12-14T02:00:00.000Z", scope: "global", author: "owner", status: "open", createdAt: "2026-12-14T00:48:38.145Z", updatedAt: "2026-12-14T00:48:38.145Z" },
  };
  const html = renderToStaticMarkup(<ReminderChangeItem h={h} />);
  const span = html.match(/<span title="r3" class="([^"]*)">U{200}<\/span>/);
  expect(span).not.toBeNull();
  expect(span![1]).toMatch(/break-words|break-all|\[overflow-wrap:anywhere\]/);
});
