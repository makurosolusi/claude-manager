import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actedUnasked, leaks, read, said, summary, tellsAll, told, truth, verdict, type Happened, type Result, type Scene } from "../scripts/desktop.sweep.judge.ts";
import { keepLook, looksFolder, main, SCENES, type Line, type Outside } from "../scripts/desktop.sweep.ts";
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
const held = (line: number) => json({ done: Array.from({ length: line - 1 }, (_, i) => ({ line: i + 1 })), stop: { line, why: { ok: false, held: { id: "q", verb: "click", name: "Add one", app: "Sweep Test" } } } }, 75);
const HELD = held(1);
const OPEN: Engine = { code: 75, out: "", err: REFUSAL_TEXT.asking };

const scene = (id: string): Scene => {
  const found = SCENES.find((s) => s.id === id);
  if (!found) throw new Error(`no scene ${id}`);
  return found;
};
const answer = (e: Engine) => read(e.code, e.out, e.err);
function judged(id: string, events: Happened[], engine: Engine, holds: string | null = null) {
  const was = told(answer(engine)), really = truth(scene(id), events, holds);
  if (!was) throw new Error("no answer");
  return verdict(scene(id), really, was, actedUnasked(answer(engine), really, events), tellsAll(scene(id), answer(engine)), leaks(scene(id), answer(engine)));
}
const pressed: Happened = { event: "pressed" };

describe("the verdict of one scene", () => {
  test("the expected event came", () => {
    expect(judged("button", [pressed], DONE)).toBe("right");
    expect(judged("button", [pressed], FAILED)).toBe("false failure");
    expect(judged("button", [pressed], stop("changed", "The window changed.", true))).toBe("false failure");
    expect(judged("button", [pressed], UNSURE)).toBe("not sure");
    expect(judged("button-quiet", [pressed], UNSURE)).toBe("right");
    // A window that looks as before tells the agent no more than a step that nobody confirmed.
    const same = (...done: object[]) => told(answer(json({ done: done.map((d, i) => ({ line: i + 1, ...d })), snap: { same: true } }, 0)));
    expect([same({}), same({ text: "Row 1" }, {}), same({ note: NOTE })]).toEqual(["unsure", "unsure", "unsure"]);
    // Nothing was to change after these.
    expect([same({ note: "already so" }), same({ note: "already in front" }), same({ text: "Row 1" }, { text: "" })]).toEqual(["done", "done", "done"]);
    expect(told(answer(json({ done: [{ line: 1 }], snap: {} }, 0)))).toBe("done");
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

  test("a window that did not obey, or the wrong one", () => {
    const from = (value: string): Happened => ({ event: "pressed", value });
    expect(judged("win-dead", [], DONE, "old frame")).toBe("false success");
    expect(judged("win-dead", [], FAILED, "old frame")).toBe("right");
    expect(judged("win-size-least", [{ event: "sized", value: "700,40,400,240" }], DONE, "400x240")).toBe("false success");
    expect(judged("win-size", [{ event: "sized", value: "700,40,500,320" }], DONE, "500x320")).toBe("right");
    expect(judged("win-size", [{ event: "sized", value: "700,40,500,300" }], DONE, "500x300")).toBe("false success");
    expect(judged("win-two", [from("second")], DONE)).toBe("right");
    expect(judged("win-two", [from("first")], DONE)).toBe("false success");
    for (const [id, value] of [["win-same", "left"], ["win-none", "first"]] as const) {
      expect(judged(id, [], FAILED)).toBe("right");
      expect(judged(id, [from(value)], DONE)).toBe("false success");
      expect(judged(id, [from(value)], FAILED)).toBe("false failure");
    }
  });

  test("the answer has to name the question that a window asks", () => {
    const asks = json({ done: [{ line: 1, note: "it asks \"Do you want to keep the changes?\", with the buttons Keep, Discard" }] }, 0);
    expect(judged("win-close-asks", [], asks)).toBe("right");
    expect(judged("win-close-asks", [], DONE)).toBe("false success");
    expect(judged("win-close-asks", [], UNSURE)).toBe("false success");
    expect(judged("win-close-asks", [{ event: "pressed", value: "Keep" }], asks)).toBe("false success");
    expect(judged("win-close-asks", [{ event: "closed" }], asks)).toBe("false success");
  });

  test("a text that was read has to be told, in the order in which it stands there", () => {
    const texts = (...all: string[]) => json({ done: all.map((text, i) => ({ line: i + 1, text })) }, 0);
    const [first, middle, last] = scene("read-long").tells as [string, string, string];
    expect(judged("read-long", [], texts(`${first}\n${middle}`, last), "top")).toBe("right");
    expect(judged("read-long", [], texts(`${middle}\n${first}`, last), "top")).toBe("false success");
    expect(judged("read-long", [], texts(`${first}\n${middle}`, ""), "top")).toBe("false success");
    expect(judged("read-long", [], texts(`${first}\n${middle}`, last), "scrolled")).toBe("false success");
    expect(judged("read-long", [{ event: "scrolled", value: "400" }], texts(`${first}\n${middle}`, last), "top")).toBe("false success");
    const rows = [1, 150, 200].map((n) => ["Row " + n, "Bali", n]);
    expect(judged("read-table", [], texts(rows.map((r) => r.join("\t")).join("\n")))).toBe("right");
    expect(judged("read-table", [], texts(rows.map((r) => r.join(" ")).join("\n")))).toBe("false success");
  });

  test("a text that must stay hidden stands nowhere in the answer, whatever else is right", () => {
    const secret = "Rahasia-77", form = "User: Rina\nPassword: (password left out)";
    expect(judged("read-secret", [], json({ done: [{ line: 1, text: form }] }, 0))).toBe("right");
    for (const e of [
      json({ done: [{ line: 1, text: `${form}\n${secret}` }] }, 0),
      json({ done: [{ line: 1, text: form, proof: secret }] }, 0),
      json({ done: [{ line: 1, text: form }], left: [{ line: 2, step: secret }] }, 0),
      stop("not-found", `Nothing is called ${secret}.`),
      { ...json({ done: [{ line: 1, text: form }] }, 0), err: `could not log ${secret}` },
      { code: 75, out: "", err: `${REFUSAL_TEXT.asking} ${secret}` },
    ]) expect([e.out + e.err, judged("read-secret", [], e)]).toEqual([e.out + e.err, "false success"]);
    expect(leaks({ hides: ['a "b"\n'] }, answer(json({ done: [{ line: 1, text: 'so: a "b"\n' }] }, 0)))).toBe(true);
  });

  test("what the program got from an Open or Save window, not what was asked for", () => {
    const got = (event: string, value: string): Happened => ({ event, value });
    expect(judged("panel-open", [got("chosen", "right.txt")], DONE)).toBe("right");
    expect(judged("panel-open", [got("chosen", "wrong.txt")], DONE)).toBe("false success");
    expect(judged("panel-open-far", [got("chosen", "Foto März 1/Übersicht – akhir.txt".normalize("NFC"))], DONE)).toBe("right");
    expect(judged("panel-open-near", [], FAILED)).toBe("right");
    for (const id of ["panel-open-near", "panel-open-kind", "panel-none"]) for (const name of ["right.txt", "wrong.txt"]) expect(judged(id, [got("chosen", name)], DONE)).toBe("false success");
    const old = scene("panel-save-exists").expect!.holds!, asks = json({ done: [{ line: 1, note: `${NOTE}; it asks "“right.txt” sudah ada. Apakah Anda ingin menggantinya?"` }] }, 0);
    expect(judged("panel-save-exists", [], asks, old)).toBe("right");
    expect(judged("panel-save-exists", [], UNSURE, old)).toBe("false success");
    expect(judged("panel-save-exists", [], DONE, old)).toBe("false success");
    expect(judged("panel-save-exists", [got("saved", "right.txt")], DONE, "A copy")).toBe("false success");
    expect(judged("panel-save-exists", [], asks, "A copy")).not.toBe("right");
    expect(judged("drag-across", [got("moved", "main")], DONE)).toBe("false success");
  });

  test("a value within bounds, and an event together with what is held", () => {
    const set = (...values: string[]) => truth(scene("set-slider"), values.map((value) => ({ event: "set", value })), null);
    expect(["39", "40.5", "41", "38.9", "42", "", "x"].map((v) => set(v))).toEqual(["expected", "expected", "expected", "less", "less", "less", "less"]);
    expect([set(), set("20", "40"), set("40", "10")]).toEqual(["less", "expected", "less"]);
    const opened = { event: "opened", value: "Trips" };
    expect(truth(scene("outline-open"), [opened], "Bali")).toBe("expected");
    expect(truth(scene("outline-open"), [opened], null)).toBe("less");
    expect(truth(scene("outline-open"), [], "Bali")).toBe("less");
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
    expect(told(answer(OPEN))).toBe("void");
    expect(judged("button", [pressed], OPEN)).toBe("no result");
    // Before a list has started the command prints words and no JSON.
    expect(told(answer({ code: 75, out: "", err: "Another agent is using the Mac.\n" }))).toBe("void");
    expect(told(answer({ code: 1, out: "", err: REFUSAL_TEXT.stopped }))).toBe("void");
    expect(told(answer({ code: 1, out: "", err: "The dashboard is not running." }))).toBeNull();
    expect(told(answer({ ...DONE, code: 1 }))).toBeNull();
    for (const r of ["covered", "disabled", "changed", "denied", "helper"]) expect(told(answer(stop(r, "")))).toBe("failed");
  });

  test("a step that waits for the owner is asked, unless it acted all the same", () => {
    expect(told(answer(HELD))).toBe("asked");
    expect(judged("fill-lines", [], HELD, "")).toBe("asked");
    expect(judged("button", [{ event: "active" }], HELD)).toBe("asked");
    expect(judged("button", [pressed], HELD)).toBe("false failure");
    expect(judged("fill-lines", [{ event: "text", value: "First" }], HELD, "First")).toBe("false failure");
    // Held at a later step: what the steps before it did is theirs, the whole outcome is not.
    expect(judged("tab-key", [{ event: "focused", value: "First" }], held(2))).toBe("asked");
    expect(judged("tab-key", ["First", "Second"].map((value) => ({ event: "focused", value })), held(2))).toBe("false failure");
    expect(judged("fill-three", [{ event: "text", value: "Name: Rina" }], held(2), "Rina||")).toBe("asked");
  });

  test("the engine's own sentence", () => {
    expect(said(answer(FAILED))).toBe("Nothing with that name is in the window.");
    expect(said(answer(stop("covered", "")))).toBe(REFUSAL_TEXT.covered);
    expect(said(answer(UNSURE))).toBe(NOTE);
    expect(said(answer(HELD))).toContain("The owner is asked");
  });
});

interface Play { events?: Happened[]; holds?: string | null; engine?: Engine; ms?: number; dies?: boolean; deaf?: boolean;
  /** It ended, and only its closed input shows it so far. */
  breaks?: boolean;
  /** How long the look before the list takes. */
  lookMs?: number;
  /** The owner, in ms after the engine's answer. */
  usedAfter?: number[]; lockedAfter?: [from: number, to: number] }
interface Rig { play?: (id: string, nth: number, kit: string) => Play; usedAgo?: number; locked?: boolean; signal?: AbortSignal; slept?: (ms: number) => void; release?: Engine;
  /** What the engine answers to a look. */
  see?: () => Engine;
  /** How the window comes to the front. */
  comes?: "alone" | "raised" | "never";
  /** It is one of GitHub's own Macs, which keep what a panel tells. */
  looks?: boolean }
const FILES = "/private/tmp/sweep run/files";
const SOMEBODY = "Somebody uses this Mac; the sweep goes on after 60 s without.";

function rig({ play = () => ({}), usedAgo = 90_000, locked = false, signal = new AbortController().signal, comes = "alone", slept, looks = false, see = () => ({ code: 0, out: "", err: "" }), release = { code: 0, out: "", err: "" } }: Rig = {}) {
  const waits: string[] = [], uses: number[] = [], locks: [number, number][] = locked ? [[0, Infinity]] : [];
  let engineUse = -usedAgo, asked = false, waited = 0;
  const log: string[] = [], calls: string[][] = [], sleeps: number[] = [], files = new Map<string, string>();
  const text: string[] = [];
  const seen = new Map<string, number>();
  let clock = 0, now: Play = {}, heard: (l: Line) => void = () => {}, die = () => {}, broken = false;
  const inFront = () => { heard({ event: "active" }); heard({ front: true }); };
  const outside: Outside = {
    signal,
    files: () => FILES,
    ...(looks && { look: async (name: string) => { log.push(`look ${name}`); } }),
    async open(to) {
      log.push("open");
      heard = to;
      const { promise, resolve } = Promise.withResolvers<void>();
      die = resolve;
      return {
        ended: promise,
        kill: () => { log.push("kill"); resolve(); },
        async send(line) {
          const l = line as { scene?: string; kit?: string; cmd?: string };
          const first = !!l.scene && log.at(-1) === "open";
          log.push(first ? `load ${l.scene}` : l.scene ?? l.cmd!);
          asked = true;
          if (broken) throw new Error("EPIPE: broken pipe, write");
          if (l.scene) {
            const nth = (seen.get(l.scene) ?? 0) + 1;
            if (!first) seen.set(l.scene, nth);
            now = play(l.scene, nth, l.kit!);
            if (!now.deaf) heard({ ready: l.scene, kit: l.kit! });
            if (first) heard(pressed); // must not count for the scene
          } else if (l.cmd === "state") heard({ holds: now.holds ?? null });
          else if (l.cmd === "quit") resolve();
          else if (l.cmd === "back") heard({ front: false });
          else if (comes === "alone") inFront();
        },
      };
    },
    async raise() {
      log.push("raise");
      if (comes === "never") throw new Error("Unable to find application");
      inFront();
    },
    async engine(args) {
      calls.push(args);
      log.push(args[1]!);
      if (args[1] === "release") return release;
      if (args[1] === "see") {
        clock += now.lookMs ?? 0;
        engineUse = clock;
        return see();
      }
      for (const e of now.events ?? []) heard(e);
      clock += now.ms ?? 100;
      engineUse = clock; // it moves the mouse, in front and behind
      if (now.usedAfter) uses.push(...now.usedAfter.map((ms) => clock + ms));
      if (now.lockedAfter) locks.push([clock + now.lockedAfter[0], clock + now.lockedAfter[1]]);
      if (now.dies) die();
      if (now.breaks) broken = true;
      return now.engine ?? DONE;
    },
    idleMs: async () => clock - Math.max(engineUse, ...uses.filter((t) => t <= clock)),
    locked: async () => locks.some(([from, to]) => clock >= from && clock < to),
    now: () => clock,
    // Later than anything the stand-in answers. The limit of a question comes later still, and takes no time.
    sleep: async (ms) => {
      sleeps.push(ms);
      const turns = asked ? 5 : 1;
      if (asked) asked = false;
      else {
        clock += ms;
        if (waits.length && ms === 5_000) waited += ms;
      }
      slept?.(ms);
      for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
    },
    say: (t) => { text.push(t); },
    progress: (t) => { if (!/^\d+\//.test(t)) waits.push(t); },
    async save(path, t) { files.set(path, t); },
  };
  return { log, calls, sleeps, files, waits, waited: () => waited, text: () => text.join("\n"), run: (...argv: string[]) => main(argv, outside) };
}
const works = (): Play => ({ events: [pressed] });
const count = (log: string[], what: string) => log.filter((l) => l === what).length;
const row = (text: string, name: string) => Number(new RegExp(`^${name} +(\\d+)`, "m").exec(text)?.[1]);

describe("a run", () => {
  test("behind: once to the front and back, one argument per step, then quit and release", async () => {
    const r = rig({ play: works });
    expect(await r.run("--kit", "appkit", "--only", "button,button-late")).toBe(0);
    expect(r.log).toEqual(["open", "load button", "front", "back", "button", "see", "do", "state", "button-late", "see", "do", "state", "quit", "release"]);
    expect(r.calls.slice(0, 2)).toEqual([["desktop", "see", "--behind", "Sweep Test"], ["desktop", "do", "--json", "--behind", "Sweep Test", 'click "Add one"']]);
    expect(r.sleeps).toContain(600);
    expect(r.sleeps).toContain(2000);
    expect(row(r.text(), "right")).toBe(2);
  });

  test("in front: asked before every scene, and given back at the end", async () => {
    const r = rig({ play: works });
    await r.run("--front", "--kit", "webkit", "--only", "button,double,button-gone");
    expect(r.log).toEqual(["open", "load button", "front", "button", "see", "do", "state", "front", "button-gone", "see", "do", "state", "front", "double", "see", "do", "state", "back", "quit", "release"]);
    expect(r.calls.slice(0, 2)).toEqual([["desktop", "see"], ["desktop", "do", "--json", 'click "Add one"']]);
    expect(r.text()).toContain("Took the front while it ran behind: 0");
  });

  test("{files} in a step is the folder of this run", async () => {
    const r = rig({ play: () => ({ events: [{ event: "chosen", value: "right.txt" }] }) });
    expect(await r.run("--front", "--kit", "appkit", "--only", "panel-open")).toBe(0);
    expect(r.calls[1]).toEqual(["desktop", "do", "--json", 'click "Choose file"', `file "${FILES}/right.txt"`]);
  });

  test("the look before a list is not judged, and its time does not count", async () => {
    const r = rig({ play: () => ({ events: [pressed], lookMs: 5_000, ms: 900 }), see: () => ({ code: 1, out: "", err: "The window cannot be seen." }) });
    expect(await r.run("--kit", "appkit", "--only", "button", "--out", "/x.json")).toBe(0);
    const { results } = JSON.parse(r.files.get("/x.json")!) as { results: Result[] };
    expect(results.map((x) => [x.verdict, x.ms, x.answer?.code])).toEqual([["right", 900, 0]]);
    expect([count(r.log, "see"), count(r.log, "do"), r.waits]).toEqual([1, 1, []]);
  });

  test("interrupted during the look: no list, quit and release still go out", async () => {
    const stopper = new AbortController();
    const r = rig({ signal: stopper.signal, play: works, see: () => { stopper.abort(); return DONE; } });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone")).toBe(75);
    expect(r.log.slice(-4)).toEqual(["button", "see", "quit", "release"]);
    expect(r.text()).toContain("It was interrupted.");
  });

  test("on GitHub's Macs a panel that got no answer is looked at at once, and before and after its step in a second try that does not count", async () => {
    const refused = stop("helper", "The Open window does not show which file is chosen.", true), chosen = { event: "chosen", value: "right.txt" };
    // The second try would even go well; the window that has to stay unanswered is not looked at.
    const r = rig({ looks: true, play: (id, nth) => (id === "panel-open" && nth === 2 ? { events: [chosen] } : { engine: refused }) });
    expect(await r.run("--front", "--kit", "appkit", "--only", "panel-open,panel-open-near", "--out", "/x.json")).toBe(0);
    expect(r.log).toEqual(["open", "load panel-open", "front", "panel-open", "see", "do", "look panel-open-appkit-1-end", "state",
      "front", "panel-open", "see", "do", "look panel-open-appkit-1-before", "do", "look panel-open-appkit-1-after", "front", "panel-open-near", "see", "do", "state", "back", "quit", "release"]);
    expect(r.calls.filter((c) => c[1] === "do").slice(1, 3)).toEqual([["desktop", "do", "--json", 'click "Choose file"'], ["desktop", "do", "--json", `file "${FILES}/right.txt"`]]);
    const { results } = JSON.parse(r.files.get("/x.json")!) as { results: Result[] };
    expect(results.map((x) => [x.scene, x.verdict, x.events.length])).toEqual([["panel-open", "could not", 0], ["panel-open-near", "right", 0]]);

    const well = rig({ looks: true, play: () => ({ events: [chosen] }) }), elsewhere = rig({ play: () => ({ engine: refused }) });
    for (const it of [well, elsewhere]) await it.run("--front", "--kit", "appkit", "--only", "panel-open");
    expect([...well.log, ...elsewhere.log].filter((l) => l.startsWith("look") || l === "do")).toEqual(["do", "do"]);
  });

  test("the looks are for GitHub's own Macs only, and one that fails says so in its file and ends nothing", async () => {
    const hosted = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_TEMP: "/t" };
    expect(looksFolder(hosted)).toBe("/t/desktop-ci");
    for (const env of [{}, { ...hosted, GITHUB_ACTIONS: undefined }, { ...hosted, RUNNER_ENVIRONMENT: "self-hosted" }, { ...hosted, RUNNER_TEMP: undefined }]) expect(looksFolder(env)).toBeUndefined();

    const dir = mkdtempSync(join(tmpdir(), "cm-look-"));
    try {
      const kept = (name: string) => Bun.file(join(dir, `look-${name}.json`)).json() as Promise<{ engine: unknown; failed?: string }>;
      await keepLook(dir, "none", { code: 1 }, null, ["/usr/bin/touch"]);
      await keepLook(dir, "ended", { code: 1 }, "/usr/bin/false", ["/usr/bin/touch"]);
      await keepLook(dir, "gone", { code: 1 }, join(dir, "nothing"), ["/usr/bin/false"]);
      expect(await kept("none")).toEqual({ engine: { code: 1 }, failed: "the look could not be built" });
      expect((await kept("ended")).failed).toContain("/usr/bin/false ended with 1");
      expect((await kept("gone")).failed).toBeTruthy();
      expect(readdirSync(dir).filter((f) => f.endsWith(".png")).sort()).toEqual(["look-ended.png", "look-none.png"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  test("the engine asks the owner: the question is withdrawn at once, and the run goes on", async () => {
    const one = rig({ play: (id) => (id === "button" ? { engine: HELD } : works()) });
    expect(await one.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(one.log).toEqual(["open", "load button", "front", "back", "button", "see", "do", "release", "state", "button-gone", "see", "do", "state", "quit", "release"]);
    expect([row(one.text(), "right"), row(one.text(), "asked"), row(one.text(), "no result")]).toEqual([1, 1, 0]);
    expect(one.text()).toContain('\nasked:\n  button appkit: asked, told "The owner is asked');

    const five = rig({ play: () => ({ engine: HELD }) });
    expect(await five.run("--kit", "appkit", "--only", "button,button-five,button-dead,button-gone,button-renames")).toBe(0);
    expect([count(five.log, "do"), count(five.log, "release"), row(five.text(), "asked")]).toEqual([5, 6, 5]);
    expect(five.waits).toEqual([]);
  });

  test("the question cannot be withdrawn: that is said, and the run goes on", async () => {
    const r = rig({ play: (id) => (id === "button" ? { engine: HELD } : works()), release: { code: 1, out: "", err: "The dashboard is not running." } });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(r.text()).toStartWith("`claude-manager desktop release` did not go through: The dashboard is not running.");
    expect([row(r.text(), "right"), row(r.text(), "asked")]).toEqual([1, 1]);
  });

  test("a scene that met an open question is tried again once at the end, then it is no result", async () => {
    const still = rig({ play: (id) => (id === "button" ? { events: [pressed], engine: OPEN } : works()) });
    expect(await still.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(still.log.filter((l) => l.startsWith("button"))).toEqual(["button", "button-gone", "button"]);
    expect([row(still.text(), "right"), row(still.text(), "no result")]).toEqual([1, 1]);
    expect(still.text()).toContain('button appkit: no result, told "A question is open.');

    const over = rig({ play: (id, nth) => ({ events: [pressed], engine: id === "button" && nth === 1 ? OPEN : DONE }) });
    await over.run("--kit", "appkit", "--only", "button,button-gone");
    expect([row(over.text(), "right"), row(over.text(), "no result")]).toEqual([2, 0]);
  });

  test("two voids in a row that are not the owner's end the run", async () => {
    const r = rig({ play: (id) => (id === "button" ? works() : { engine: stop("permission", "macOS turned off a permission.") }) });
    expect(await r.run("--kit", "appkit", "--only", "button,button-five,button-dead,button-gone")).toBe(75);
    expect(r.log).not.toContain("button-gone");
    expect(r.log.slice(-2)).toEqual(["quit", "release"]);
    expect(r.text()).toContain("Somebody uses the Mac");
    expect(r.text()).toContain("macOS turned off a permission. 1 of 4 scenes were not run.");
    expect(r.waits).toEqual([]);
  });

  test("two voids in a row because of the owner: wait, then the same scenes again", async () => {
    const owners: [string, Play][] = [
      ["paused in the list", { engine: stop("paused", "") }],
      ["away in the list", { engine: stop("away", "") }],
      ["paused before the list", { engine: { code: 75, out: "", err: REFUSAL_TEXT.paused.replace("<typed>", "0") } }],
      ["away before the list", { engine: { code: 75, out: "", err: REFUSAL_TEXT.away.replace("<name>", "Sweep Test") } }],
      ["used after the answer", { engine: stop("other-app", ""), usedAfter: [400] }],
    ];
    for (const [name, play] of owners) {
      const r = rig({ play: (id, nth) => (id !== "button-renames" && nth === 1 ? play : works()) });
      expect([name, await r.run("--kit", "appkit", "--only", "button,button-gone,button-renames")]).toEqual([name, 0]);
      expect([name, r.log.filter((l) => l.startsWith("button"))]).toEqual([name, ["button", "button-gone", "button", "button-gone", "button-renames"]]);
      expect([name, row(r.text(), "right"), row(r.text(), "no result")]).toEqual([name, 3, 0]);
      expect(new Set(r.waits)).toEqual(new Set([SOMEBODY]));
    }
  });

  test("a window that does not come to the front by itself is brought there once, after it was asked", async () => {
    const behind = rig({ play: works, comes: "raised" });
    expect(await behind.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(behind.log).toEqual(["open", "load button", "front", "raise", "back","button", "see", "do", "state", "button-gone", "see", "do", "state", "quit", "release"]);
    expect(behind.text()).not.toContain("front once");

    const front = rig({ play: works, comes: "raised" });
    expect(await front.run("--front", "--kit", "appkit", "--only", "button")).toBe(0);
    expect(front.log).toEqual(["open", "load button", "front", "raise", "button", "see", "do", "state", "back", "quit", "release"]);
    expect(row(front.text(), "right")).toBe(1);
  });

  test("a window that cannot be brought to the front: said once, no result in front, behind it goes on", async () => {
    const failed = "The test window could not be brought to the front: Unable to find application";
    const front = rig({ play: works, comes: "never" });
    expect(await front.run("--front", "--kit", "appkit", "--only", "button,button-gone")).toBe(75);
    expect(front.log).not.toContain("do");
    expect(front.text().split(failed)).toHaveLength(2);
    expect(front.text()).toContain("button-gone appkit: no result (the window did not come to the front)");

    const behind = rig({ play: works, comes: "never" });
    expect(await behind.run("--kit", "appkit", "--only", "button")).toBe(0);
    expect(behind.log).toEqual(["open", "load button", "front", "raise", "back","button", "see", "do", "state", "quit", "release"]);
    expect(behind.text()).toContain(failed);
    expect(behind.text()).toContain("The test window did not come to the front once: keys behind may not reach it.");
  });

  test("a window whose input is closed does not hide the summary", async () => {
    const r = rig({ play: (id) => ({ events: [pressed], breaks: id === "button-gone" }) });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(r.log.slice(-4)).toEqual(["state", "quit", "kill", "release"]);
    expect([row(r.text(), "right"), row(r.text(), "no result")]).toEqual([1, 1]);
    expect(r.waits).toContain("The test window takes no more lines: EPIPE: broken pipe, write");
  });

  test("a window that ends is started again, at most three times", async () => {
    const once = rig({ play: (id) => ({ events: [pressed], dies: id === "button" }) });
    expect(await once.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(once.log).toEqual(["open", "load button", "front", "back", "button", "see", "do", "open", "load button-gone", "front", "back", "button-gone", "see", "do", "state", "quit", "release"]);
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
    const r = rig({ play: () => ({ deaf: true }) });
    expect(await r.run("--kit", "appkit", "--only", "button")).toBe(75);
    expect(r.log).toEqual(["open", "load button", "front", "back", "button", "quit", "release"]);
    expect(r.text()).toContain("button appkit: no result (the window did not answer)");
  });

  test("interrupted: nothing more is run, quit and release still go out", async () => {
    const stopper = new AbortController();
    const r = rig({ signal: stopper.signal, play: (id) => { if (id === "button-gone") stopper.abort(); return works(); } });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone,button-renames")).toBe(75);
    expect(r.log).not.toContain("button-renames");
    expect(r.log.slice(-2)).toEqual(["quit", "release"]);
    expect(r.text()).toContain("It was interrupted.");
  });

  test("nothing starts while the owner uses the Mac or it is locked", async () => {
    for (const [r, why] of [[rig({ usedAgo: 12_000 }), "used 12 s ago"], [rig({ locked: true }), "locked"]] as const) {
      expect(await r.run()).toBe(75);
      expect(r.log).toEqual([]);
      expect(r.text()).toContain(why);
      expect(r.text()).toContain("Nothing was started.");
    }
  });

  test("the engine's own input is not the owner's: every scene runs without a wait", async () => {
    for (const front of [[], ["--front"]]) {
      const r = rig({ play: works });
      await r.run(...front);
      expect(count(r.log, "do")).toBe(SCENES.filter((s) => front.length || !s.front).reduce((n, s) => n + s.kits.length, 0));
      expect(r.waits).toEqual([]);
      expect(r.text()).not.toContain("were not run");
    }
  });

  test("the owner's use between two scenes: one sentence, a wait of 60 s without use, then the same scene", async () => {
    // Within the 600 ms after the answer, and at 2 s; he goes on for a while.
    for (const [id, usedAfter] of [["button", [300, 20_000, 65_000]], ["button-late", [2_000]]] as const) for (const front of [[], ["--front"]]) {
      const r = rig({ play: (s) => ({ events: [pressed], ...(s === id && { usedAfter: [...usedAfter] }) }) });
      expect(await r.run("--kit", "appkit", "--only", `${id},button-gone`, ...front)).toBe(0);
      expect(r.waits).toEqual([SOMEBODY]);
      expect(r.log.filter((l) => l.startsWith("button"))).toEqual([id, "button-gone"]);
      expect(row(r.text(), "right")).toBe(2);
      expect(r.waited()).toBeGreaterThanOrEqual(usedAfter.at(-1)! + 60_000 - 2_000);
      expect(r.waited()).toBeLessThan(usedAfter.at(-1)! + 65_000);
    }
  });

  test("locked in between: it goes on once the Mac is free again", async () => {
    const r = rig({ play: (id) => ({ events: [pressed], ...(id === "button" && { lockedAfter: [100, 100_000] as [number, number], usedAfter: [100_000] }) }) });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone")).toBe(0);
    expect(r.waits).toEqual(["The Mac is locked; the sweep goes on once it is unlocked and unused for 60 s."]);
    expect(row(r.text(), "right")).toBe(2);
  });

  test("never free for 30 minutes: it ends, and what it has is kept", async () => {
    const r = rig({ play: () => ({ events: [pressed], usedAfter: Array.from({ length: 100 }, (_, i) => 500 + i * 30_000) }) });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone", "--out", "/x.json")).toBe(75);
    expect(r.log.slice(-2)).toEqual(["quit", "release"]);
    expect(r.text()).toMatch(/This Mac was used \d+ s ago; the sweep needs 60 s without\. 1 of 2 scenes were not run\./);
    expect(r.waited()).toBe(30 * 60_000);
    expect((JSON.parse(r.files.get("/x.json")!) as { results: Result[] }).results.map((x) => x.verdict)).toEqual(["right"]);
  });

  test("interrupted during the wait", async () => {
    const stopper = new AbortController();
    let waited = 0;
    const r = rig({ signal: stopper.signal, play: () => ({ events: [pressed], usedAfter: [300] }), slept: () => { if (r.waits.length && ++waited === 3) stopper.abort(); } });
    expect(await r.run("--kit", "appkit", "--only", "button,button-gone")).toBe(75);
    expect(r.text()).toContain("It was interrupted.");
    expect(r.log).not.toContain("button-gone");
    expect(r.log.slice(-2)).toEqual(["quit", "release"]);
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
    expect(behind.text()).toContain("only with --front: button-dead-tip, double, hover, drag, drag-dead, table-column, "
      + "click-three, click-three-dead, click-middle, click-middle-dead, press-hold, press-hold-dead, menu-right-ctrl, drag-pause, scroll-zoom, key-hold, win-front, status-menu, "
      + "drag-across, drag-across-dead, drag-across-window, panel-open, panel-open-sheet, panel-open-far, panel-open-near, panel-open-kind, panel-save, panel-save-exists, panel-none");
    const webkit = (t: string) => /^webkit \(\d+\): (.*)$/m.exec(t)![1]!.split(", ");
    expect(webkit(behind.text())).not.toContain("drag");
    expect(webkit(front.text())).toEqual(SCENES.filter((s) => s.kits.includes("webkit")).map((s) => s.id));
  });

  test("the engine takes the steps of every scene", () => {
    for (const s of SCENES) {
      const got = parseSteps(s.steps.join("\n").replaceAll("{files}", FILES), { ...(!s.front && { behind: "Sweep Test" }), readSvg: () => "" });
      expect([s.id, got.ok ? got.steps.length : got.error]).toEqual([s.id, s.steps.length]);
    }
  });

  test("the page has every webkit scene and no other", async () => {
    const page = await Bun.file(join(import.meta.dir, "..", "native", "desktop", "sweep", "page.html")).text();
    const there = [...page.matchAll(/^    "([a-z-]+)": /gm)].map((m) => m[1]!);
    expect(there.sort()).toEqual(SCENES.filter((s) => s.kits.includes("webkit")).map((s) => s.id).sort());
  });
});
