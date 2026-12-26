// Nothing claims "no bots", "idle" or "none running" about something it has not read (T-1774).
import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { SummaryStrip } from "../src/web/components/managers.summary.tsx";
import { presenceSummary } from "../src/web/components/presence.pill.tsx";

afterEach(() => setCurrentLang("en"));

const strip = (helpers: number) => renderToStaticMarkup(<SummaryStrip host="running" attention={[]} canWrite={false} helpers={helpers} />);

test("Home: the Working now tile does not say no bots work while a row counts a helper it cannot show yet", () => {
  expect(strip(1)).toContain("Not checked yet");
  expect(strip(1)).not.toContain("No bots working");
  expect(strip(0)).toContain("No bots working");
});

const row = { id: "m1", name: "alpha", agent: "manager", status: "waiting", workers: 0 } as unknown as ManagerRow;

test("header: managers not read on this visit are not called idle or not running", () => {
  const now = Date.now();
  expect(presenceSummary([row], now).text).toBe("1 manager idle");
  expect(presenceSummary([row], now, true).text).toBe("Not checked yet");
  expect(presenceSummary([], now, true).text).toBe("Not checked yet");
  setCurrentLang("id");
  expect(presenceSummary([row], now, true).text).toBe("Belum dicek");
});
