import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AskBox } from "../src/web/components/job.ask.box.tsx";
import { AskCardView } from "../src/web/components/job.ask.card.tsx";
import { canRead, cardOf, isMissing, scheduleFrom, shownChecks, whenOf, withProject } from "../src/web/lib/job.ask.ts";
import { whenText } from "../src/web/lib/job.when.words.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { BRIEF_MAX } from "../src/jobs/job.limits.ts";
import type { AskCheck, JobSchedule } from "../src/jobs/job.types.ts";

const NOW = new Date("2026-12-27T10:00:00Z");
const TZ = "UTC";
const reading = { title: "Berita AI", schedule: { at: "07:00", tz: TZ }, deliver: "telegram" as const, needs: ["web" as const], project: "" };
const checks: AskCheck[] = [{ need: "claude", ok: true }, { need: "web", ok: true }, { need: "telegram", ok: false }];
const card = (more: AskCheck[] = checks) => cardOf("berita ai tiap pagi", reading, more);
const view = (c = card(), stale = false) =>
  renderToStaticMarkup(<AskCardView card={c} projects={[]} stale={stale} saving={false} running={false} tried={false} onChange={() => {}} onSignedIn={() => {}} onSave={() => {}} onTry={() => {}} />);

afterEach(() => setCurrentLang("en"));

describe("sentence card model", () => {
  test("words the schedule", () => {
    setCurrentLang("id");
    const text = (s: Omit<JobSchedule, "tz">) => whenText({ ...s, tz: TZ }, NOW);
    expect(text({ at: "07:00", more: ["17:00"] })).toBe("Setiap hari 07.00 dan 17.00");
    expect(text({ at: "07:00", monthDay: 1 })).toBe("Tanggal 1 tiap bulan 07.00");
    expect(text({ at: "07:00", on: "2026-12-28" })).toBe("Sekali, besok 07.00");
    expect(text({ every: 60 })).toBe("Setiap jam");
  });

  test("the chip keeps a schedule as it was", () => {
    for (const s of [{ at: "07:00" }, { at: "07:00", days: [1, 2, 3, 4, 5] }, { at: "07:00", monthDay: 3 }, { every: 30 }, { at: "07:00", on: "2026-12-28" }]) {
      const out = scheduleFrom(whenOf({ ...s, tz: TZ }, NOW), TZ, NOW);
      expect(out).toEqual({ schedule: { ...s, tz: TZ } });
    }
  });

  test("a half filled chip is an error, not a schedule", () => {
    const w = whenOf(reading.schedule, NOW);
    for (const bad of [{ at: "" }, { kind: "days" as const, days: [] }, { kind: "monthly" as const, monthDay: "32" }, { kind: "every" as const, every: "1" }, { kind: "once" as const, on: "2026-12-26" }]) {
      expect(scheduleFrom({ ...w, ...bad }, TZ, NOW)).toHaveProperty("error");
    }
  });

  test("read length, shown checks and a dropped project", () => {
    expect(canRead(" a ")).toBe(false);
    expect(canRead("a".repeat(BRIEF_MAX))).toBe(true);
    expect(canRead("a".repeat(BRIEF_MAX + 1))).toBe(false);
    expect(shownChecks(checks).map((c) => c.need)).toEqual(["web", "telegram"]);
    expect(isMissing(checks)).toBe(true);
    const c = cardOf("x y", { ...reading, needs: ["project"] }, [{ need: "project", ok: false, name: "toko" }]);
    expect(c.unknown).toBe("toko");
    expect(withProject(c, "")).toMatchObject({ project: "", needs: [] });
    expect(withProject(c, "")).not.toHaveProperty("unknown");
    expect(withProject(card(), "/work/shop").needs).toEqual(["web", "project"]);
    expect(withProject(withProject(card(), "/work/shop"), "/work/app").needs).toEqual(["web", "project"]);
  });
});

describe("sentence box and card", () => {
  test("the button row sticks to the bottom with its own background, also while a saved job is changed", () => {
    for (const changing of [false, true]) {
      const html = renderToStaticMarkup(<AskCardView card={card()} projects={[]} stale={false} saving={false} running={false} tried={false} changing={changing} onChange={() => {}} onSignedIn={() => {}} onSave={() => {}} onTry={() => {}} />);
      const row = /<div class="([^"]*sticky[^"]*)">(.*?)<\/div><\/section>/.exec(html)!;
      expect(row[1]!.split(" ")).toEqual(expect.arrayContaining(["sticky", "bottom-0", "-mx-4", "bg-[color-mix(in_oklab,var(--muted)_40%,var(--background))]"]));
      expect(row[2]).toContain(changing ? "Save changes" : "Try it now");
    }
  });

  test("a missing Telegram warns with a link and Save stays on", () => {
    setCurrentLang("id");
    const html = view();
    expect(html).toContain("Telegram belum terhubung");
    expect(html).toContain("Hubungkan");
    expect(html).toContain("Bisa mencari di internet");
    expect(html).toContain("Disimpan sebagai draf");
    expect(html).not.toContain("disabled=\"\"");
  });

  test("a stale card cannot be saved", () => {
    expect(view(card(), true)).toContain("disabled=\"\"");
  });

  test("the arrow sits inside a one-line box with the same room above and below, on a phone too", () => {
    const html = renderToStaticMarkup(<AskBox text="x" reading={false} onText={() => {}} onRead={() => {}} />);
    const classes = (tag: string) => html.match(new RegExp(`<${tag}[^>]* class="([^"]*)"`))![1]!.split(" ");
    expect(classes("textarea")).toEqual(expect.arrayContaining(["block", "min-h-13", "sm:min-h-11", "py-[13px]", "sm:py-[9px]", "leading-6", "pr-14"]));
    expect(classes("textarea")).not.toContain("min-h-11");
    expect(classes("button")).toEqual(expect.arrayContaining(["absolute", "right-1.5", "bottom-1", "size-9", "max-sm:size-11"]));
  });

  test("empty box offers examples; too long says so and keeps the text", () => {
    const box = (text: string) => renderToStaticMarkup(<AskBox text={text} reading={false} onText={() => {}} onRead={() => {}} />);
    expect(box("")).toContain("Remind me every Friday");
    const long = box("a".repeat(BRIEF_MAX + 1));
    expect(long).toContain("job-sentence-error");
    expect(long).toContain("a".repeat(BRIEF_MAX + 1));
  });
});
