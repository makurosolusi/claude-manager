import { describe, expect, test } from "bun:test";
import type { ProbeRun } from "../src/voice/voice.presence.ts";
import { createViewed, parseScreens, parseViewed, readScreens } from "../src/voice/voice.viewed.ts";

const WATCHED = "tcp4       0      0  100.64.0.8.5900        100.64.0.1.52311       ESTABLISHED";
const LISTENING = "tcp4       0      0  *.5900                 *.*                    LISTEN";
const WATCHING_ANOTHER = "tcp4       0      0  100.64.0.8.52400       100.64.0.9.5900        ESTABLISHED";

describe("parseViewed", () => {
  test.each([
    ["watched", `Active Internet connections\n${LISTENING}\n${WATCHED}\n`, true],
    ["only listening", LISTENING, false],
    ["this Mac watching another", WATCHING_ANOTHER, false],
    ["a closing connection", WATCHED.replace("ESTABLISHED", "TIME_WAIT"), false],
    ["empty", "", false],
  ])("%s", (_, out, is) => {
    expect(parseViewed(out)).toBe(is);
  });
});

describe("the screens this Mac watches", () => {
  const LONG = "tcp6       0      0  fd7a:115c:a1e0::1.52401 fd7a:115c:a1e0:ab12:4843:cd96:6258:b240.5900 ESTABLISHED";
  test("the foreign addresses, each once; not who watches this one", () => {
    expect(parseScreens([LISTENING, WATCHED, WATCHING_ANOTHER, WATCHING_ANOTHER, LONG, ""].join("\n"))).toEqual(["100.64.0.9", "fd7a:115c:a1e0:ab12:4843:cd96:6258:b240"]);
  });

  test("none off macOS, when netstat fails or is not there", async () => {
    const run: ProbeRun = async () => ({ code: 0, stdout: WATCHING_ANOTHER });
    expect(await readScreens(run, "darwin")).toEqual(["100.64.0.9"]);
    expect(await readScreens(run, "linux")).toEqual([]);
    expect(await readScreens(async () => ({ code: 1, stdout: WATCHING_ANOTHER }), "darwin")).toEqual([]);
    expect(await readScreens(async () => { throw new Error("not found"); }, "darwin")).toEqual([]);
  });
});

function probe(platform: NodeJS.Platform = "darwin") {
  let t = 0;
  let runs = 0;
  let turns = 0;
  const answer = { run: (async () => ({ code: 0, stdout: WATCHED })) as ProbeRun };
  const viewed = createViewed({ platform, now: () => t, run: (argv) => (runs++, answer.run(argv)) });
  /** Asks after `ms`, and lets the probe answer. */
  const ask = async (ms = 0) => { t += ms; viewed.check(() => turns++); await Bun.sleep(0); };
  return { viewed, answer, ask, runs: () => runs, turns: () => turns };
}

describe("createViewed", () => {
  test("asked 20 times within a second: one run, and the change is said once", async () => {
    const p = probe();
    for (let i = 0; i < 20; i++) p.viewed.check(() => {});
    await Bun.sleep(0);
    for (let i = 0; i < 20; i++) await p.ask(50);
    expect([p.runs(), p.viewed.on()]).toEqual([1, true]);
  });

  test("asks again after 15 s; `changed` only when it turned", async () => {
    const p = probe();
    await p.ask();
    await p.ask(15_000);
    expect([p.runs(), p.turns()]).toEqual([2, 1]);
    p.answer.run = async () => ({ code: 0, stdout: LISTENING });
    await p.ask(15_000);
    expect([p.viewed.on(), p.turns()]).toEqual([false, 2]);
  });

  test.each<[string, ProbeRun]>([
    ["missing", async () => { throw new Error("not found"); }],
    ["killed for taking too long", async () => ({ code: null, stdout: WATCHED })],
  ])("netstat %s: the last value stays one more round, then not watched", async (_, broken) => {
    const p = probe();
    await p.ask();
    p.answer.run = broken;
    await p.ask(15_000);
    expect(p.viewed.on()).toBe(true);
    await p.ask(15_000);
    expect([p.viewed.on(), p.turns()]).toEqual([false, 2]);
  });

  test("off macOS nothing is run", async () => {
    const p = probe("linux");
    await p.ask();
    expect([p.runs(), p.viewed.on()]).toEqual([0, false]);
  });
});
