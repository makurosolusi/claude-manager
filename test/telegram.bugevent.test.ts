import { expect, test } from "bun:test";
import { eventText } from "../src/events/events.log.ts";
import { withBugEvents } from "../src/telegram/telegram.bugevent.ts";
import { senderPrefix } from "../src/telegram/telegram.sender.ts";
import { createWatchdog, WATCHDOG_ALERT_MS } from "../src/telegram/telegram.watchdog.ts";

// A `bug:` host log line is also recorded as one `bug` event; the watchdog alert and the unknown-project header both write one.

const T0 = 1_800_000_000_000; // test-only clock

function recorder() {
  const lines: string[] = [];
  const events: { kind: string; project: string | null; detail: string }[] = [];
  const log = withBugEvents((l) => void lines.push(l), async (kind, project, detail) => void events.push({ kind, project, detail }));
  return { lines, events, log };
}

test("the bug template renders one plain line", () => {
  expect(eventText("bug", "something broke")).toBe("Host bug: something broke");
});

test("the 10-min watchdog alert appends exactly one bug event", () => {
  const { lines, events, log } = recorder();
  let now = T0;
  const wd = createWatchdog({
    pending: () => [{ key: "k1", managerId: "m1", since: T0 } as never],
    push: () => undefined, nameOf: () => "app", lang: () => "en", doing: () => null, managers: () => [], now: () => now, log,
  });
  now = T0 + WATCHDOG_ALERT_MS;
  wd.tick();
  wd.tick();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ kind: "bug", project: null });
  expect(events[0]!.detail).toContain("unanswered after 10 min");
  expect(lines).toHaveLength(1);
});

test("the unknown-project fallback appends one bug event", () => {
  const { events, log } = recorder();
  expect(senderPrefix({ machine: "office" }, log)).toContain("(project unknown)");
  expect(events).toHaveLength(1);
  expect(events[0]!.detail).toContain("machine office");
});

test("a normal log line records no event, and a failing append is logged", async () => {
  const { lines, events, log } = recorder();
  log("telegram: fine");
  expect(events).toHaveLength(0);
  const out: string[] = [];
  withBugEvents((l) => void out.push(l), () => Promise.reject(new Error("disk full")))("bug: x");
  await Promise.resolve();
  await Promise.resolve();
  expect(out.at(-1)).toContain("disk full");
  expect(lines).toEqual(["telegram: fine"]);
});
