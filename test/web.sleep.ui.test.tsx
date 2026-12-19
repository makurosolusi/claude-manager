import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SLEEP_NO_END } from "../src/policy/policy.sleep.constants.ts";
import type { SleepState, SleepView } from "../src/server/policy.types.ts";
import { SleepPanel } from "../src/web/components/sleep.panel.tsx";
import { SleepStrip } from "../src/web/components/sleep.strip.tsx";
import { SleepToggle, sleepOffReason } from "../src/web/components/sleep.toggle.tsx";
import { extendedUntil, isAsleep, sleepChoices, sleepStarter, sleepStripText } from "../src/web/lib/policy.status.ts";
import { getSleepSnap, refreshSleep, resetSleepStore, startSleepFeed } from "../src/web/lib/sleep.live.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

const NOW = new Date("2026-12-18T23:00:00").getTime();
const iso = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const view = (over: Partial<SleepView> = {}): SleepView => ({
  state: "asleep", since: iso(-1), until: iso(8), projectDir: "/work", maxContinues: 10,
  counts: { decisions: 0, escalations: 0, queued: 0, continues: 0, managerDecisions: 0 }, sessions: [], ...over,
});
const state = (sleep: SleepView | null, blocker: string | null = null): SleepState => ({ sleep, etag: "e1", blocker });

// The components read the real clock; pin it to the fixture's NOW so `until: iso(8)` is still ahead whatever day the suite runs.
beforeEach(() => { setSystemTime(NOW); resetSleepStore(); });
afterEach(() => { setSystemTime(); closeManagersSocket(); });

describe("sleep helpers", () => {
  test("isAsleep: only a current sleep before its end, or one without an end", () => {
    expect(isAsleep(null, NOW)).toBe(false);
    expect(isAsleep(view(), NOW)).toBe(true);
    expect(isAsleep(view({ until: SLEEP_NO_END }), NOW)).toBe(true);
    expect(isAsleep(view({ until: iso(-0.5) }), NOW)).toBe(false);
    expect(isAsleep(view({ state: "expired" }), NOW)).toBe(false);
    expect(isAsleep(view({ state: "ended" }), NOW)).toBe(false);
  });

  test("sleepStripText: until HH:MM, no end, time over, nothing for an ended sleep", () => {
    expect(sleepStripText(view(), NOW)).toMatch(/^Owner asleep until \d\d:\d\d$/);
    expect(sleepStripText(view({ until: SLEEP_NO_END }), NOW)).toBe("Owner asleep until you wake it");
    expect(sleepStripText(view({ state: "expired" }), NOW)).toBe("Sleep time is over, not woken yet");
    expect(sleepStripText(view({ state: "ended" }), NOW)).toBeNull();
    expect(sleepStripText(null, NOW)).toBeNull();
  });

  test("sleepStarter names who started it", () => {
    expect(sleepStarter(undefined)).toBe("");
    expect(sleepStarter("dashboard")).toBe("you");
    expect(sleepStarter("cli")).toBe("the command line");
    expect(sleepStarter("manager:abc")).toBe("manager abc");
  });

  test("sleepChoices: 8 h first, the morning one says Today before 07:00, an open end last", () => {
    const evening = sleepChoices(new Date("2026-12-18T23:00:00"));
    expect(evening.map((c) => c.label)).toEqual(["For 8 h", "Tomorrow 07:00", "For 1 day", "Until I wake it"]);
    expect(evening[0]!.input).toEqual({ for: "8h" });
    expect(evening[3]!.input).toEqual({ until: "off" });
    expect(sleepChoices(new Date("2026-12-18T03:00:00"))[1]!.label).toBe("Today 07:00");
  });

  test("extendedUntil adds 2 h; a sleep without an end has nothing to extend", () => {
    expect(extendedUntil(iso(8))).toBe(iso(10));
    expect(extendedUntil(SLEEP_NO_END)).toBeNull();
  });
});

describe("sleep store", () => {
  test("refreshSleep publishes the state; a failed read keeps it and marks failed", async () => {
    await refreshSleep(async () => state(view()));
    expect(getSleepSnap()).toEqual({ state: state(view()), failed: false });
    await refreshSleep(async () => { throw new Error("down"); });
    expect(getSleepSnap().failed).toBe(true);
    expect(getSleepSnap().state?.sleep).toEqual(view());
  });

  test("a slow older read never overwrites a newer one", async () => {
    let release!: () => void;
    const slow = refreshSleep(() => new Promise<SleepState>((r) => { release = () => r(state(null)); }));
    await refreshSleep(async () => state(view()));
    release();
    await slow;
    expect(getSleepSnap().state?.sleep).toEqual(view());
  });

  test("feed: reads at once, again on a sleep event and on focus; stop removes both listeners", async () => {
    const handlers = new Map<string, () => void>();
    const socket = { on: (ev: string, cb: () => void) => { handlers.set(ev, cb); return () => void handlers.delete(ev); } };
    const focus = new Map<string, () => void>();
    const win = { addEventListener: (t: string, f: () => void) => void focus.set(t, f), removeEventListener: (t: string) => void focus.delete(t) };
    const doc = { visibilityState: "hidden", addEventListener() {}, removeEventListener() {} };
    let reads = 0;
    const read = async () => state(reads++ === 0 ? null : view());
    const stop = startSleepFeed(socket as never, read, { win: win as never, doc });
    await Bun.sleep(0);
    expect(reads).toBe(1);
    expect(getSleepSnap().state?.sleep).toBeNull();
    handlers.get("sleep")!();
    await Bun.sleep(0);
    expect(reads).toBe(2);
    expect(getSleepSnap().state?.sleep).toEqual(view());
    focus.get("focus")!();
    await Bun.sleep(0);
    expect(reads).toBe(3);
    stop();
    expect(handlers.size).toBe(0);
    expect(focus.size).toBe(0);
  });
});

describe("sleep toggle states", () => {
  test("sleepOffReason: read-only wins, then the managed-settings blocker, else null", () => {
    expect(sleepOffReason(false, "Managed")).toContain("read-only");
    expect(sleepOffReason(true, "Managed")).toBe("Managed");
    expect(sleepOffReason(null, null)).toBeNull();
  });

  test("nothing is drawn before the first read", () => {
    expect(renderToStaticMarkup(<SleepToggle />)).toBe("");
    expect(renderToStaticMarkup(<SleepStrip />)).toBe("");
  });

  test("awake: not pressed, popover offers the four choices and a custom time", async () => {
    await refreshSleep(async () => state(null));
    const html = renderToStaticMarkup(<SleepToggle />);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-label="Sleep mode"');
    expect(html).toContain("For 8 h");
    expect(html).toContain("Until I wake it");
    expect(html).toContain('type="time"');
    expect(html).not.toContain("Wake now");
    expect(renderToStaticMarkup(<SleepStrip />)).toBe("");
  });

  test("asleep: pressed, popover shows the end, starter, reason, Wake now and +2 h; the strip appears", async () => {
    await refreshSleep(async () => state(view({ by: "manager:m1", reason: "owner went to bed" })));
    const toggle = renderToStaticMarkup(<SleepToggle />);
    expect(toggle).toContain('aria-pressed="true"');
    expect(toggle).toContain("Started by manager m1");
    expect(toggle).toContain("Why: owner went to bed");
    expect(toggle).toContain("Wake now");
    expect(toggle).toContain("+2 h");
    expect(renderToStaticMarkup(<SleepStrip />)).toContain("Owner asleep until");
  });

  test("time over but not woken: the popover says so and offers Wake now, not a new sleep", async () => {
    await refreshSleep(async () => state(view({ state: "expired", until: new Date(Date.now() - 60_000).toISOString() })));
    const html = renderToStaticMarkup(<SleepToggle />);
    expect(html).toContain("Sleep time is over");
    expect(html).toContain("Wake now");
    expect(html).not.toContain("For 8 h");
    expect(html).not.toContain(">Awake<");
    expect(renderToStaticMarkup(<SleepStrip />)).toContain("not woken yet");
  });

  test("an ended sleep is awake again: choices to sleep, no Wake", async () => {
    await refreshSleep(async () => state(view({ state: "ended", endedAt: iso(-0.1), until: iso(-0.5) })));
    const html = renderToStaticMarkup(<SleepToggle />);
    expect(html).toContain(">Awake<");
    expect(html).toContain("For 8 h");
    expect(html).not.toContain("Wake now");
    expect(renderToStaticMarkup(<SleepStrip />)).toBe("");
  });

  test("a sleep without an end offers no +2 h; a blocker disables every action and says why", () => {
    const open = renderToStaticMarkup(<SleepPanel state={state(view({ until: SLEEP_NO_END }))} asleep blockedBy={null} />);
    expect(open).toContain("Wake now");
    expect(open).not.toContain("+2 h");
    const blocked = renderToStaticMarkup(<SleepPanel state={state(null, "Managed settings")} asleep={false} blockedBy="Managed settings" now={new Date(NOW)} />);
    expect(blocked).toContain("Managed settings");
    expect(blocked.match(/<button[^>]*disabled/g)?.length).toBe(5);
  });
});
