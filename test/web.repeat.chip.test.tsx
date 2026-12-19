import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReminderAddForm } from "../src/web/components/reminders.float.list.tsx";
import { isRepeating, REPEATS, RepeatChip, repeatBrief, repeatJobBody } from "../src/web/components/repeat.chip.tsx";

const FIRST = new Date(2026, 11, 21, 9, 30); // a Monday, local time
const at = (r: "hourly" | "daily" | "weekly") => repeatJobBody(r, "Stretch", "/p", FIRST, "UTC", Date.UTC(2026, 11, 20));

test("the chip row lists the four choices with Once pressed by default and 44px targets below sm", () => {
  const html = renderToStaticMarkup(<RepeatChip value="once" onChange={() => {}} />);
  expect(REPEATS.map((r) => r.label)).toEqual(["Once", "Every hour", "Every day", "Every week"]);
  for (const r of REPEATS) expect(html).toContain(r.label);
  expect(html).toMatch(/aria-pressed="true"[^>]*>Once/);
  expect(html).toContain("max-sm:min-h-touch");
  expect(html).toContain("flex-wrap");
});

test("a repeat makes a telegram job with a labelled brief and the matching schedule", () => {
  const h = at("hourly"), d = at("daily"), w = at("weekly");
  for (const b of [h, d, w]) { expect(b.type).toBe("telegram"); expect(b.brief).toBe("Repeating reminder: Stretch"); expect(b.project).toBe("/p"); expect("agent" in b).toBe(false); }
  expect(h.schedule).toEqual({ every: 60, tz: "UTC" });
  expect(d.schedule).toEqual({ at: "09:30", tz: "UTC" });
  expect(w.schedule).toEqual({ at: "09:30", days: [1], tz: "UTC" });
});

test("the add form shows Repeat only when a project is known", () => {
  const form = (repeatable?: boolean) => renderToStaticMarkup(<ReminderAddForm onAdd={async () => true} busy={false} repeatable={repeatable} />);
  expect(form()).not.toContain("Every week");
  expect(form(true)).toContain("Every week");
});

test("the label is recognised and kept within the brief limit", () => {
  expect(isRepeating(repeatBrief("x"))).toBe(true);
  expect(isRepeating("x")).toBe(false);
  expect(repeatBrief("y".repeat(100_000)).length).toBeLessThan(100_000);
});
