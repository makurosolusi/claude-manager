import { describe, expect, test } from "bun:test";
import { parseHidIdle, parseLocked, parseMediaAwake, probePresence, route, type PresenceFacts, type RouteEnv } from "../src/voice/voice.presence.ts";

const NOW = 10_000_000;
const MIN = 60_000;
const away: PresenceFacts = { hidIdleMs: 30 * MIN, locked: false, mediaAwake: false, webSeenAt: null, telegramAt: null, browserAt: null };
const env: RouteEnv = { now: NOW, quiet: false, telegram: true, canPlay: true };
const S = { where: "auto", awayMin: 5, whenPresent: false, telegram: true } as const;
const P = { ...S, whenPresent: true } as const;

describe("route", () => {
  test("an idle, unlocked Mac with a player plays here", () => {
    expect(route(away, S, env)).toBe("computer");
  });
  test("a locked Mac goes to Telegram; without Telegram it stays text", () => {
    expect(route({ ...away, locked: true }, S, env)).toBe("telegram");
    expect(route({ ...away, locked: true }, S, { ...env, telegram: false })).toBe("text");
  });
  test("with voice.telegram off, auto goes tab, Mac, then text and never Telegram", () => {
    const off = { ...S, telegram: false };
    expect(route({ ...away, browserAt: NOW - MIN, locked: true }, off, env)).toBe("browser");
    expect(route(away, off, env)).toBe("computer");
    expect(route({ ...away, locked: true }, off, env)).toBe("text");
    expect(route(away, { ...off, where: "telegram" }, env)).toBe("text");
  });
  test("quiet hours or sleep mean text", () => {
    expect(route(away, S, { ...env, quiet: true })).toBe("text");
  });
  test("recent input at the Mac, the dashboard or Telegram means text", () => {
    expect(route({ ...away, hidIdleMs: 4 * MIN }, S, env)).toBe("text");
    expect(route({ ...away, webSeenAt: NOW - 4 * MIN }, S, env)).toBe("text");
    expect(route({ ...away, webSeenAt: NOW - 6 * MIN }, S, env)).toBe("computer");
    expect(route({ ...away, telegramAt: NOW - MIN }, S, env)).toBe("text");
    expect(route({ ...away, telegramAt: NOW - 3 * MIN }, S, env)).toBe("computer");
  });
  test("whenPresent speaks at the screen: a ready tab first, else this Mac, else text, never Telegram", () => {
    const here = { ...away, hidIdleMs: MIN, webSeenAt: NOW - MIN };
    expect(route(here, S, env)).toBe("text");
    expect(route({ ...here, browserAt: NOW - MIN }, P, env)).toBe("browser");
    expect(route(here, P, env)).toBe("computer");
    expect(route({ ...here, mediaAwake: true }, P, env)).toBe("computer");
    expect(route(here, P, { ...env, canPlay: false })).toBe("text");
    expect(route({ ...here, locked: true }, P, env)).toBe("text");
    expect(route(here, { ...P, where: "telegram" }, env)).toBe("text");
  });
  test("whenPresent still obeys quiet hours and a recent Telegram message, and away still reaches Telegram", () => {
    const here = { ...away, hidIdleMs: MIN, browserAt: NOW - MIN };
    expect(route(here, P, { ...env, quiet: true })).toBe("text");
    expect(route({ ...here, telegramAt: NOW - MIN }, P, env)).toBe("text");
    expect(route({ ...away, locked: true }, P, env)).toBe("telegram");
  });
  test("awayMin moves the threshold", () => {
    expect(route({ ...away, hidIdleMs: 4 * MIN }, { ...S, awayMin: 2 }, env)).toBe("computer");
  });
  test("a video or call keeping the display awake means text", () => {
    expect(route({ ...away, mediaAwake: true }, S, env)).toBe("text");
  });
  test("where limits the choice", () => {
    expect(route(away, { ...S, where: "telegram" }, env)).toBe("telegram");
    expect(route(away, { ...S, where: "computer" }, env)).toBe("computer");
    expect(route({ ...away, locked: true }, { ...S, where: "computer" }, env)).toBe("text");
  });
  test("a tab that reported in within two minutes plays the update, ahead of this Mac and Telegram", () => {
    expect(route({ ...away, browserAt: NOW - MIN }, S, env)).toBe("browser");
    expect(route({ ...away, browserAt: NOW - MIN, locked: true }, S, env)).toBe("browser");
    expect(route({ ...away, browserAt: NOW - 3 * MIN }, S, env)).toBe("computer");
  });
  test("a tab does not override an owner who is active, quiet hours or media", () => {
    const tab = { ...away, browserAt: NOW - 1000 };
    expect(route({ ...tab, webSeenAt: NOW - MIN }, S, env)).toBe("text");
    expect(route({ ...tab, hidIdleMs: MIN }, S, env)).toBe("text");
    expect(route(tab, S, { ...env, quiet: true })).toBe("text");
    expect(route({ ...tab, mediaAwake: true }, S, env)).toBe("text");
  });
  test("where=browser plays only in a ready tab, else text; computer and telegram ignore tabs", () => {
    expect(route({ ...away, browserAt: NOW - MIN }, { ...S, where: "browser" }, env)).toBe("browser");
    expect(route(away, { ...S, where: "browser" }, env)).toBe("text");
    expect(route({ ...away, browserAt: NOW - MIN }, { ...S, where: "computer" }, env)).toBe("computer");
    expect(route({ ...away, browserAt: NOW - MIN }, { ...S, where: "telegram" }, env)).toBe("telegram");
  });
  test("no player, or an unknown idle time, never plays here", () => {
    expect(route(away, S, { ...env, canPlay: false })).toBe("telegram");
    expect(route({ ...away, hidIdleMs: null }, S, env)).toBe("telegram");
    expect(route({ ...away, locked: null }, S, env)).toBe("telegram");
  });
});

const HID = '    | |   "HIDIdleTime" = 1800000000000\n    | |   "Other" = 5';
const LOCKED = "<dict>\n\t<key>CGSSessionScreenIsLocked</key>\n\t<true/>\n\t<key>x</key>\n\t<integer>1</integer></dict>";
const PMSET = [
  "Assertion status system-wide:",
  "   PreventUserIdleDisplaySleep    1",
  "Listed by owning process:",
  '   pid 412(caffeinate): [0x1] 00:10:00 PreventUserIdleDisplaySleep named: "caffeinate command-line tool"',
  '   pid 77(Safari): [0x2] 00:01:00 NoIdleSleepAssertion named: "x"',
].join("\n");

describe("parsers", () => {
  test("HIDIdleTime nanoseconds become milliseconds", () => {
    expect(parseHidIdle(HID)).toBe(1_800_000);
    expect(parseHidIdle("nothing")).toBeNull();
  });
  test("the lock flag is read from the session plist and absent means unlocked", () => {
    expect(parseLocked(LOCKED)).toBe(true);
    expect(parseLocked("<dict><key>CGSSessionScreenIsLocked</key><false/></dict>")).toBe(false);
    expect(parseLocked("<dict></dict>")).toBe(false);
  });
  test("only another app's display assertion counts as media; caffeinate and ours do not", () => {
    expect(parseMediaAwake(PMSET)).toBe(false);
    expect(parseMediaAwake(PMSET + '\n   pid 900(Google Chrome): [0x3] 00:02:00 PreventUserIdleDisplaySleep named: "Playing video"')).toBe(true);
    expect(parseMediaAwake('   pid 5(claude-manager): [0x3] 00:02:00 PreventUserIdleDisplaySleep named: "x"')).toBe(false);
  });
});

describe("probePresence", () => {
  const run = async (argv: string[]) => ({ code: 0, stdout: argv[0] === "pmset" ? PMSET : argv.includes("IOHIDSystem") ? HID : LOCKED });
  test("reads the three facts on macOS", async () => {
    expect(await probePresence({ platform: "darwin", run })).toEqual({ hidIdleMs: 1_800_000, locked: true, mediaAwake: false });
  });
  test("off macOS nothing is run and nothing is known", async () => {
    const never = async () => {
      throw new Error("must not run");
    };
    expect(await probePresence({ platform: "linux", run: never })).toEqual({ hidIdleMs: null, locked: null, mediaAwake: false });
  });
  test("a failing probe leaves its own fact unknown", async () => {
    const r = await probePresence({ platform: "darwin", run: async (argv) => (argv[0] === "pmset" ? { code: 1, stdout: "" } : argv.includes("IOHIDSystem") ? { code: 0, stdout: HID } : Promise.reject(new Error("x"))) });
    expect(r).toEqual({ hidIdleMs: 1_800_000, locked: null, mediaAwake: false });
  });
});
