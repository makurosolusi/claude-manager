import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DataTable } from "../src/web/components/data.table.tsx";
import { jobColumns } from "../src/web/components/job.row.tsx";
import type { JobView } from "../src/web/lib/jobs.client.ts";

// QC batch 7 (main cdbaaef5), measured in a real browser on an isolated dashboard with seeded data. Layout cannot be measured in
// bun test, so each test pins the markup behind a measured failure. All of these fail on purpose until the markup is fixed.
const read = (p: string) => Bun.file(p).text();

// FAIL /jobs at 390 and 280 px: the last-run text "Last run: failed · 8:14 PM" is a no-wrap span wider than its cell
// (child right 187 > parent 155 at 390 px) and at 280 px the job column is squeezed to 21 px (names unreadable, rows 100 px tall).
// The last run is now said in the row's sentence (JobLine): it wraps, long words break, and it is never one cut line.
test("the job row's sentence wraps inside its cell", () => {
  const job: JobView = {
    id: "j1", type: "schedule", agent: "researcher", project: "/work/acme/app", brief: "summarise issues", schedule: { at: "09:00", tz: "UTC" },
    caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, expiresAt: "2026-12-09T10:00:00.000Z", status: "active", runs: 1, failStreak: 1,
    createdBy: "owner", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", spentToday: 0, waitingForOk: false,
    lastRun: { id: "r1", jobId: "j1", n: 1, managerId: "", startedAt: "2026-12-01T09:00:00.000Z", status: "failed", summary: "x".repeat(80) },
  };
  const html = renderToStaticMarkup(createElement(DataTable<JobView>, { label: "Jobs", rows: [job], columns: jobColumns(true, () => {}), rowKey: (j) => j.id }));
  const [, cell = "", line = ""] = /<span class="([^"]*)"><span[\s\S]*?<span title="[^"]*" class="([^"]*)">Last run failed/.exec(html) ?? [];
  expect(cell).toContain("min-w-0");
  expect(cell).toContain("whitespace-normal");
  expect(line).toContain("[overflow-wrap:anywhere]");
  expect(line).not.toMatch(/truncate|whitespace-nowrap|line-clamp-1\b/);
});

test("the Job column of the jobs table keeps a readable minimum width on a phone", async () => {
  const src = await read("src/web/components/job.row.tsx");
  const col = /\{ id: "job",[^\n]*/.exec(src)?.[0] ?? "";
  expect(col).toMatch(/min-w-|minWidth/);
});

// FAIL /reminders at 280 px: "Mark all done" ends at x=279 while its group ends at x=251 (28 px past the banner).
test("the due-reminders banner's button group wraps instead of overflowing at 280 px", async () => {
  const src = await read("src/web/components/reminder.bars.tsx");
  const group = /<div className="(flex gap-2 max-sm:w-full[^"]*)">/.exec(src)?.[1] ?? "";
  expect(group).not.toBe("");
  expect(group).toMatch(/flex-wrap|min-w-0/);
});

// FAIL /telegram at 280 px, not linked: the composer's placeholder is the same long sentence as the hint line under it,
// wraps to two lines in a one-row textarea and is cut off ("to send notes" half hidden).
test("a disabled Telegram composer does not use the long hint as its placeholder", async () => {
  const src = await read("src/web/components/telegram.composer.tsx");
  expect(src).not.toMatch(/placeholder=\{off \? disabledReason/);
});

// FAIL home at 390 px: the "+N" / "Show all 10" avatar-stack button measures 26x22 px (phone tap target is 44).
test("the avatar stack's show-all button has a 44 px tap target on a phone", async () => {
  const src = await read("src/web/components/face.stack.tsx");
  const btn = /aria-label=\{say\.all\(bots\.length\)\}[\s\S]*?className=\{cn\("([^"]*)"/.exec(src)?.[1] ?? "";
  expect(btn).not.toBe("");
  expect(btn).toMatch(/max-sm:min-h-11/);
  expect(btn).toMatch(/max-sm:min-w-11/);
});

// FAIL phone: the Notes "All" author chip and the header's Managers link (presence pill) measure 32x44 px.
test("the Notes author chips are 44 px wide as well as tall on a phone", async () => {
  const src = await read("src/web/components/notes.author.tsx");
  expect(src).toMatch(/max-sm:min-h-touch max-sm:min-w-touch/);
});

test("the header's phone Managers link is 44 px wide as well as tall", async () => {
  const src = await read("src/web/components/presence.pill.tsx");
  const link = /<a href="#\/managers" className=\{cn\(ring, "([^"]*)"/.exec(src)?.[1] ?? "";
  expect(link).toMatch(/min-h-11/);
  expect(link).toMatch(/min-w-11/);
});

test("a disabled Telegram composer has a short placeholder and keeps the reason as the line under it", async () => {
  const src = await read("src/web/components/telegram.composer.tsx");
  expect(src).toMatch(/placeholder=\{off \? TG_SAY\(\)\.offPlaceholder : TG_SAY\(\)\.placeholder\}/);
  const said = await read("src/web/lib/telegram.words.ts");
  expect(said).toMatch(/offPlaceholder: "Message to your phone",/);
  expect(said).toMatch(/offPlaceholder: "Pesan ke ponsel Anda",/);
  expect(src).toMatch(/id="tg-composer-why"[^>]*>\{disabledReason\}/);
});
