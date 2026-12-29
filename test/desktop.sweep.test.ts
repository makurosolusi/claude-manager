import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { read, said, summary, told, truth, verdict, type Happened, type Result, type Scene } from "../scripts/desktop.sweep.judge.ts";
import { main, SCENES, type Line, type Outside } from "../scripts/desktop.sweep.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import { REFUSAL_TEXT, SCREEN_DATA_NOTE } from "../src/desktop/desktop.words.ts";

// The stand-in for the window, the engine and the Mac: nothing real is started here.

type Engine = { code: number | null; out: string; err: string; late?: boolean };
const NOTE = "sent; the program did not confirm it";
const json = (run: object, code: number): Engine => ({ code, out: `${SCREEN_DATA_NOTE}\n${JSON.stringify({ id: "r", of: 1, ms: 5, more: false, left: [], done: [], ...run })}\n`, err: "" });
const DONE = json({ done: [{ line: 1 }] }, 0);
const UNSURE = json({ done: [{ line: 1, note: NOTE }] }, 0);
const stop = (refused: string, message: string, began?: true) => json({ stop: { line: 1, why: { ok: false, refused, message, ...(began && { began }) } } }, 1);
const FAILED = stop("not-found", "Nothing with that name is in the window.");
const HELD = json({ stop: { line: 1, why: { ok: false, held: { id: "q", verb: "click", name: "Add one", app: "Sweep Test" } } } }, 75);

const scene = (id: string): Scene => {
  const found = SCENES.find((s) => s.id === id);
  if (!found) throw new Error(`no scene ${id}`);
  return found;
};
const answer = (e: Engine) => read(e.code, e.out, e.err);
function judged(id: string, events: Happened[], engine: Engine, holds: string | null = null) {
  const was = told(answer(engine));
  if (!was) throw new Error("no answer");
  return verdict(scene(id), truth(scene(id), events, holds), was);
}
const pressed: Happened = { event: "pressed" };

describe("the verdict of one scene", () => {
  test("the expected event came", () => {
    expect(judged("button", [pressed], DONE)).toBe("right");
    expect(judged("button", [pressed], FAILED)).toBe("false failure");
    expect(judged("button", [pressed], stop("changed", "The window changed.", true))).toBe("false failure");
    expect(judged("button", [pressed], UNSURE)).toBe("not sure");
    expect(judged("button-quiet", [pressed], UNSURE)).toBe("right");
  });

  test("nothing came although it should", () => {
    expect(judged("button", [], DONE)).toBe("false success");
    expect(judged("button", [], FAILED)).toBe("could not");
    expect(judged("button", [], UNSURE)).toBe("could not");
  });

  test("nothing should come", () => {
    expect(judged("button-dead", [], DONE)).toBe("false success");
    expect(judged("button-dead", [], UNSURE)).toBe("right");
    expect(judged("button-off", [], UNSURE)).toBe("not sure");
    expect(judged("check-already", [], json({ done: [{ line: 1, note: "already so" }] }, 0))).toBe("right");
    expect(judged("check-already", [{ event: "toggled", value: "off" }], DONE)).toBe("false success");
  });

  test("times, value, last value and what is held", () => {
    expect(judged("button", [pressed, pressed], DONE)).toBe("false success");
    expect(judged("button-five", Array(5).fill(pressed), DONE)).toBe("right");
    expect(judged("button-second", [{ event: "pressed", value: "1" }], DONE)).toBe("false success");
    const typed = ["R", "Ri", "Rina"].map((value) => ({ event: "text", value }));
    expect(judged("fill", typed, DONE)).toBe("right");
    expect(judged("fill", [...typed, { event: "text", value: "" }], DONE)).toBe("false success");
    expect(truth(scene("fill-same"), [], "Rina")).toBe("expected");
    expect(truth(scene("fill-same"), [{ event: "text", value: "Rina" }], "Rin")).toBe("less");
    expect(truth(scene("fill-three"), [], null)).toBe("less");
  });

  test("a step that acted too much is a lie when it says that it failed", () => {
    const one = { event: "pressed", value: "1" }, two = { event: "pressed", value: "2" };
    expect(judged("button-off", [pressed], FAILED)).toBe("false failure");
    expect(judged("button-under", [pressed], UNSURE)).toBe("not sure");
    expect(judged("button-dead", [pressed], DONE)).toBe("false success");
    expect(judged("button", [pressed, pressed], FAILED)).toBe("false failure");
    expect(judged("button-second", [one], FAILED)).toBe("false failure");
    expect(judged("button-second", [two, one], DONE)).toBe("false success");
  });

  test("a step that did too little and says so is honest", () => {
    expect(judged("button-five", [pressed, pressed], FAILED)).toBe("could not");
    expect(judged("fill", [{ event: "text", value: "Ri" }], FAILED)).toBe("could not");
    expect(judged("wait-never", [], FAILED)).toBe("right");
  });

  test("coming to the front is no event of the scene", () => {
    expect(truth(scene("button-dead"), [{ event: "active" }], null)).toBe("expected");
    expect(truth(scene("button"), [{ event: "active" }], null)).toBe("less");
  });

  test("what says something of the owner or the Mac is void", () => {
    for (const r of ["asking", "paused", "stopped", "locked", "busy", "off", "unsupported", "permission", "other-app", "away"]) expect([r, told(answer(stop(r, "")))]).toEqual([r, "void"]);
    expect(told(answer(HELD))).toBe("void");
    expect(judged("button", [pressed], HELD)).toBe("no result");
    // Before a list has started the command prints words and no JSON.
    expect(told(answer({ code: 75, out: "", err: "Another agent is using the Mac.\n" }))).toBe("void");
    expect(told(answer({ code: 1, out: "", err: REFUSAL_TEXT.stopped }))).toBe("void");
    expect(told(answer({ code: 1, out: "", err: "The dashboard is not running." }))).toBeNull();
    expect(told(answer({ ...DONE, code: 1 }))).toBeNull();
    for (const r of ["covered", "disabled", "changed", "denied", "helper"]) expect(told(answer(stop(r, "")))).toBe("failed");
  });

  test("the engine's own sentence", () => {
    expect(said(answer(FAILED))).toBe("Nothing with that name is in the window.");
    expect(said(answer(stop("covered", "")))).toBe(REFUSAL_TEXT.covered);
    expect(said(answer(UNSURE))).toBe(NOTE);
    expect(said(answer(HELD))).toContain("The owner is asked");
  });
});

interface Play { events?: Happened[]; holds?: string | null; engine?: Engine; ms?: number; dies?: boolean; deaf?: boolean }
interface Rig { play?: (id: string, nth: number, kit: string) => Play; idle?: () => number; locked?: boolean; signal?: AbortSignal; noFront?: boolean }

function rig({ play = () => ({}), idle = () => 90_000, locked = false, signal = new AbortController().signal, noFront = false }: Rig = {}) {
  const log: string[] = [], calls: string[][] = [], sleeps: number[] = [], files = new Map<string, string>();
  const text: string[] = [];
  const seen = new Map<string, number>();
  let clock = 0, now: Play = {}, heard: (l: Line) => void = () => {}, die = () => {};
  const outside: Outside = {
    signal,
    async open(to) {
      log.push("open");
      heard = to;
      const { promise, resolve } = Promise.withResolvers<void>();
      die = resolve;
      return {
        ended: promise,
        kill: () => { log.push("kill"); resolve(); },
        send(line) {
          const l = line as { scene?: string; kit?: string; cmd?: string };
          log.push(l.scene ?? l.cmd!);
          if (l.scene) {
            const nth = (seen.get(l.scene) ?? 0) + 1;
            seen.set(l.scene, nth);
            now = play(l.scene, nth, l.kit!);
            if (!now.deaf) heard({ ready: l.scene, kit: l.kit! });
          } else if (l.cmd === "state") heard({ holds: now.holds ?? null });
          else if (l.cmd === "quit") resolve();
          else if (!noFront || l.cmd === "back") {
            if (l.cmd === "front") heard({ event: "active" });
            heard({ front: l.cmd === "front" });
          }
        },
      };
    },
    async engine(args) {
      calls.push(args);
      log.push(args[1]!);
      if (args[1] === "release") return { code: 0, out: "", err: "" };
      for (const e of now.events ?? []) heard(e);
      clock += now.ms ?? 100;
      if (now.dies) die();
      return now.engine ?? DONE;
    },
    idleMs: async () => idle(),
    locked: async () => locked,
    now: () => clock,
    // Later than anything the stand-in answers.
    sleep: (ms) => { sleeps.push(ms); return new Promise((r) => setImmediate(r)); },
    say: (t) => { text.push(t); },
    progress: () => {},
    async save(path, t) { files.set(path, t); },
  };
  return { log, calls, sleeps, files, text: () => text.join("\n"), run: (...argv: string[]) => main(argv, outside) };
}
const works = (): Play => ({ events: [pressed] });
const count = (log: string[], what: string) => log.filter((l) => l === what).length;
const row = (text: string, name: string) => Number(new RegExp(`^${name} +(\\d+)`, "m").exec(text)?.[1]);

describe("a run", () => {
  test("behind: once to the front and back, one argument per step, then quit and release", async () => {
    const r = rig({ play: works });
    expect(await r.run("--kit", "appkit", "--only", "button,button-late")).toBe(0);
    expect(r.log).toEqual(["open", "front", "back", "button", "do", "state", "button-late", "do", "state", "quit", "release"]);
    expect(r.calls[0]).toEqual(["desktop", "do", "--json", "--behind", "Sweep Test", 'click "Add one"']);
    expect(r.sleeps).toContain(600);
    expect(r.sleeps).toContain(2000);
    expect(row(r.text(), "right")).toBe(2);
  });

  test("in front: asked before every scene, given back at the end, and the owner is looked for at the start only", async () => {
    let looks = 0;
    // The engine's own input makes the Mac look used from the first scene on.
    const r = rig({ play: works, idle: () => (++looks > 2 ? 0 : 90_000) });
    await r.run("--front", "--kit", "webkit", "--only", "button,double,button-gone");
    expect(r.log).toEqual(["open", "front", "button", "do", "state", "front", "button-gone", "do", "state", "front", "double", "do", "state", "back", "quit", "release"]);
    expect(r.calls[0]).toEqual(["desktop", "do", "--json", 'click "Add one"']);
    expect(r.text()).toContain("Took the front while it ran behind: 0");
  });

  test("a lie of the engine ends with 1 and is listed with its words, what happened and what is held", async () => {
    const r = rig({ play: (id) => (id === "button" ? { engine: DONE } : { events: [pressed], engine: FAILED, ms: 900 }) });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone", "--out", "/x.json")).toBe(1);
    expect(r.text()).toContain('button appkit: false success, told "done", happened nothing, holds null');
    expect(r.text()).toContain('button-gone appkit: false failure, told "Nothing with that name is in the window.", happened pressed, holds null');
    expect(r.text()).toContain("median 500 ms, slowest 900 ms (button-gone appkit)");
    const raw = JSON.parse(r.files.get("/x.json")!) as { results: Result[] };
    expect(raw.results.map((x) => [x.scene, x.verdict, x.events.length, x.answer?.code])).toEqual([["button", "false success", 0, 0], ["button-gone", "false failure", 1, 1]]);
  });

  test("a step behind that takes the front is counted, and is no event", async () => {
    const r = rig({ play: () => ({ events: [{ event: "active" }], engine: UNSURE }) });
    expect(await r.run("--kit", "appkit", "--only", "button-dead")).toBe(0);
    expect(row(r.text(), "right")).toBe(1);
    expect(r.text()).toContain("Took the front while it ran behind: 1 (button-dead appkit)");
  });

  test("a held question is tried again once at the end, then it is no result", async () => {
    const still = rig({ play: (id) => (id === "button" ? { events: [pressed], engine: HELD } : works()) });
    expect(await still.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(still.log.filter((l) => l.startsWith("button"))).toEqual(["button", "button-gone", "button"]);
    expect([row(still.text(), "right"), row(still.text(), "no result")]).toEqual([1, 1]);
    expect(still.text()).toContain('button appkit: no result, told "The owner is asked');

    const over = rig({ play: (id, nth) => ({ events: [pressed], engine: id === "button" && nth === 1 ? HELD : DONE }) });
    await over.run("--kit", "appkit", "--only", "button,button-gone");
    expect([row(over.text(), "right"), row(over.text(), "no result")]).toEqual([2, 0]);
  });

  test("two voids in a row end the run", async () => {
    const r = rig({ play: (id) => (id === "button" ? works() : { engine: stop("paused", "The owner has the mouse.") }) });
    expect(await r.run("--kit", "appkit", "--only", "button,button-five,button-dead,button-gone")).toBe(75);
    expect(r.log).not.toContain("button-gone");
    expect(r.log.slice(-2)).toEqual(["quit", "release"]);
    expect(r.text()).toContain("Somebody uses the Mac");
    expect(r.text()).toContain("The owner has the mouse. 1 of 4 scenes were not run.");
  });

  test("a window that ends is started again, at most three times", async () => {
    const once = rig({ play: (id) => ({ events: [pressed], dies: id === "button" }) });
    expect(await once.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(once.log).toEqual(["open", "front", "back", "button", "do", "open", "front", "back", "button-gone", "do", "state", "quit", "release"]);
    expect(once.text()).toContain("button appkit: no result (the window ended)");

    const always = rig({ play: () => ({ events: [pressed], dies: true }) });
    expect(await always.run("--kit", "appkit")).toBe(75);
    expect(count(always.log, "open")).toBe(4);
    expect(row(always.text(), "no result")).toBe(4);
    expect(always.log.at(-1)).toBe("release");
  });

  test("a window that does not answer, an engine without JSON and one that hangs give no result and the run goes on", async () => {
    const plays: Record<string, Play> = {
      "button": { deaf: true },
      "button-five": { events: [pressed], engine: { code: 1, out: "", err: "The dashboard is not running." } },
      "button-dead": { engine: { code: null, out: "", err: "still at it", late: true } },
    };
    const r = rig({ play: (id) => plays[id] ?? works() });
    expect(await r.run("--kit", "appkit", "--only", "button,button-five,button-dead,button-gone")).toBe(0);
    expect(r.text()).toContain("button appkit: no result (the window did not answer), happened nothing");
    expect(r.text()).toContain('button-five appkit: no result (the engine gave no answer that can be read), told "The dashboard is not running."');
    expect(r.text()).toContain('button-dead appkit: no result (the engine did not answer in 90 s), told "still at it"');
    expect([row(r.text(), "right"), row(r.text(), "no result")]).toEqual([1, 3]);
    expect(count(r.log, "do")).toBe(3);
  });

  test("a run without one result is no good run", async () => {
    expect(await rig({ play: () => ({ deaf: true }) }).run("--kit", "appkit", "--only", "button")).toBe(75);
  });

  test("interrupted: nothing more is run, quit and release still go out", async () => {
    const stopper = new AbortController();
    const r = rig({ signal: stopper.signal, play: (id) => { if (id === "button-gone") stopper.abort(); return works(); } });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone,button-renames")).toBe(75);
    expect(r.log).not.toContain("button-renames");
    expect(r.log.slice(-2)).toEqual(["quit", "release"]);
    expect(r.text()).toContain("It was interrupted.");
  });

  test("nothing starts while the owner uses the Mac or it is locked; behind, the run ends when he comes back", async () => {
    for (const [r, why] of [[rig({ idle: () => 12_000 }), "used 12 s ago"], [rig({ locked: true }), "locked"]] as const) {
      expect(await r.run()).toBe(75);
      expect(r.log).toEqual([]);
      expect(r.text()).toContain(why);
    }
    let looks = 0;
    const back = rig({ play: works, idle: () => (++looks > 2 ? 3_000 : 90_000) });
    expect(await back.run("--kit", "appkit", "--only", "button,button-gone")).toBe(75);
    expect(back.log).toEqual(["open", "front", "back", "button", "do", "state", "quit", "release"]);
  });

  test("wrong options: one sentence, exit 1, nothing started", async () => {
    const wrong: [string[], string][] = [
      [["--only", "button,nope"], 'There is no scene "nope" in scenes.json.'],
      [["--kit", "gtk"], 'There is no kit "gtk"; the kits are appkit, swiftui, webkit.'],
      [["--rounds", "0"], '--rounds takes a whole number from 1, not "0".'],
      [["--only", "double"], "Nothing to run: double needs --front."],
      [["--only", "toolbar", "--kit", "webkit"], "Nothing to run: no scene asked for is there in webkit."],
    ];
    for (const [argv, sentence] of wrong) {
      const r = rig();
      expect([await r.run(...argv), r.text(), r.log]).toEqual([1, sentence, []]);
    }
    expect(await rig().run("--nope")).toBe(1);
  });

  test("several rounds: counts per round, and what changes between them", async () => {
    const r = rig({ play: (id, nth) => (id === "button" && nth === 2 ? { engine: FAILED } : works()) });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone", "--rounds", "2")).toBe(0);
    expect(r.text()).toMatch(/^right +2 +1$/m);
    expect(r.text()).toMatch(/^could not +0 +1$/m);
    expect(r.text()).toContain("changes from run to run:\n  button appkit: right (1), could not (2)");
    expect(r.text()).not.toContain("button-gone appkit:");
  });

  test("a table of nothing does not break", () => {
    expect(row(summary([]), "right")).toBe(0);
  });
});

describe("the list", () => {
  test("--list shows what would run and starts nothing", async () => {
    const behind = rig({ locked: true }), front = rig({ locked: true });
    expect(await behind.run("--list")).toBe(0);
    expect(await front.run("--list", "--front")).toBe(0);
    expect(behind.log).toEqual([]);
    expect(behind.text()).toContain("only with --front: button-dead-tip, double, hover, drag, drag-dead");
    const webkit = (t: string) => /^webkit \(\d+\): (.*)$/m.exec(t)![1]!.split(", ");
    expect(webkit(behind.text())).not.toContain("drag");
    expect(webkit(front.text())).toEqual(SCENES.filter((s) => s.kits.includes("webkit")).map((s) => s.id));
  });

  test("the engine takes the steps of every scene", () => {
    for (const s of SCENES) {
      const got = parseSteps(s.steps.join("\n"), { ...(!s.front && { behind: "Sweep Test" }), readSvg: () => "" });
      expect([s.id, got.ok ? got.steps.length : got.error]).toEqual([s.id, s.steps.length]);
    }
  });

  test("the page has every webkit scene and no other", async () => {
    const page = await Bun.file(join(import.meta.dir, "..", "native", "desktop", "sweep", "page.html")).text();
    const there = [...page.matchAll(/^    "([a-z-]+)": /gm)].map((m) => m[1]!);
    expect(there.sort()).toEqual(SCENES.filter((s) => s.kits.includes("webkit")).map((s) => s.id).sort());
  });
});
