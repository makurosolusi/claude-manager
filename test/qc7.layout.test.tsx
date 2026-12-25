import { expect, test } from "bun:test";

// QC batch 7 (main cdbaaef5), measured in a real browser on an isolated dashboard with seeded data. Layout cannot be measured in
// bun test, so each test pins the markup behind a measured failure. All of these fail on purpose until the markup is fixed.
const read = (p: string) => Bun.file(p).text();

// FAIL /jobs at 390 and 280 px: the last-run text "Last run: failed · 8:14 PM" is a no-wrap span wider than its cell
// (child right 187 > parent 155 at 390 px) and at 280 px the job column is squeezed to 21 px (names unreadable, rows 100 px tall).
test("the job row's last-run text can wrap or truncate inside its cell", async () => {
  const src = await read("src/web/components/job.row.tsx");
  const span = /<span className="([^"]*)">\{j\.lastRun \? lastRunText/.exec(src)?.[1] ?? "";
  expect(span).not.toBe("");
  expect(span).toMatch(/min-w-0/);
  expect(span).toMatch(/truncate|break-words|text-wrap/);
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
