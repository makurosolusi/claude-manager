// One clock in the dashboard: 24 hours with a colon, in both languages. The scan keeps a new screen from bringing back its own format.
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { setCurrentLang } from "../src/lang/lang.ts";
import { fmtClock, fmtClockSeconds, fmtTime } from "../src/web/lib/format.ts";

const WEB = join(import.meta.dir, "..", "src", "web");

/** A time format able to print AM/PM or a dotted time. `toLocaleString` on a number or an amount is not one. */
const OWN_TIME = /toLocaleTimeString|timeStyle|\bhour:\s*"(?:numeric|2-digit)"|new Date\([^;]*?\)\.toLocaleString\(/;

/** Files that may format an hour themselves, and why. */
const ALLOWED: Record<string, string> = {
  "lib/format.ts": "the shared clock",
  "lib/journey.timeline.words.ts": "en-GB h23 in the dashboard's time zone",
  "lib/journey.timeline.scale.ts": "reads the parts of a time zone, shows nothing",
  "lib/gantt.scale.ts": "en-GB h23 in the chart's time zone",
  "lib/job.schedule.ts": "takes the parts and joins them with a colon",
};

afterAll(() => setCurrentLang("en"));

test("both languages read 24 hours with a colon", () => {
  for (const lang of ["en", "id"] as const) {
    setCurrentLang(lang);
    for (const [d, clock] of [[new Date(2026, 10, 27, 0, 5, 9), "00:05"], [new Date(2026, 10, 27, 18, 28, 9), "18:28"]] as const) {
      expect(fmtClock(d)).toBe(clock);
      expect(fmtClockSeconds(d)).toBe(`${clock}:09`);
      expect(fmtTime(d.toISOString(), d.getTime())).toEndWith(`, ${clock}`);
    }
  }
});

test("a bad time reads as a dash and never throws", () => {
  for (const bad of [new Date("nonsense"), new Date(Number.NaN)]) {
    expect(fmtClock(bad)).toBe("—");
    expect(fmtClockSeconds(bad)).toBe("—");
  }
  for (const bad of ["nonsense", Number.NaN, null, undefined]) expect(fmtTime(bad)).toBe("—");
});

test("the scan sees the formats it is there for", () => {
  for (const bad of [`d.toLocaleTimeString([])`, `new Date(at).toLocaleString()`, `{ timeStyle: "short" }`, `{ hour: "numeric" }`]) expect(OWN_TIME.test(bad)).toBe(true);
  for (const fine of [`n.toLocaleString("en-US")`, `{ hour: "Hour" }`, `fmtClock(new Date(at))`]) expect(OWN_TIME.test(fine)).toBe(false);
});

test("no screen formats a clock time of its own", async () => {
  const found: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(WEB)) {
    if (ALLOWED[file]) continue;
    const lines = (await Bun.file(join(WEB, file)).text()).split("\n");
    lines.forEach((line, i) => { if (OWN_TIME.test(line)) found.push(`src/web/${file}:${i + 1}: ${line.trim().slice(0, 100)}`); });
  }
  expect(found).toEqual([]);
});
