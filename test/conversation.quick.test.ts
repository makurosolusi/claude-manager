import { describe, expect, test } from "bun:test";
import { ANSWER_MS, createQuick, GO_MS, HINT_MS, JUDGE_MS } from "../src/web/lib/conversation.quick.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";

// T-2358 part B: hint after a short pause, go after a longer one, drop when the owner speaks on.

const M = "m1";
const flush = () => new Promise<void>((r) => setImmediate(r));

function setup(opts: { reject?: QuickCall["do"][]; wait?: (ms: number) => Promise<void> } = {}) {
  let now = 1_000;
  const calls: QuickCall[] = [];
  const outs: QuickOut[] = [];
  const goes: ((out: QuickOut) => void)[] = [];
  const q = createQuick({
    managerId: M,
    now: () => now,
    onOut: (o) => outs.push(o),
    wait: opts.wait,
    call: (c) => {
      calls.push(c);
      if (opts.reject?.includes(c.do)) return Promise.reject(new Error("gone"));
      if (c.do === "go") return new Promise<QuickOut>((r) => { goes.push(r); });
      return Promise.resolve({ kind: "pass", mac: "" });
    },
  });
  const beat = (text: string, quietMs: number) => q.beat({ text, textAt: now, quietMs });
  const answer = async (kind: QuickOut["kind"], i = goes.length - 1) => { goes[i]!({ kind, mac: "Mac" }); await flush(); };
  const sent = () => calls.map((c) => `${c.do}${c.turn}`);
  return { q, calls, outs, beat, answer, sent, pass: (ms: number) => { now += ms; } };
}

describe("hint and go", () => {
  test("one hint at 0.35 s, one go at 0.8 s, same number", () => {
    const h = setup();
    for (const ms of [100, HINT_MS - 1]) h.beat("buka Safari", ms);
    expect(h.calls).toEqual([]);
    for (const ms of [HINT_MS, 500, GO_MS - 1]) h.beat("buka Safari", ms);
    expect(h.sent()).toEqual(["hint1"]);
    for (const ms of [GO_MS, 900, 2_000]) h.beat("buka Safari.", ms);
    expect(h.sent()).toEqual(["hint1", "go1"]);
    expect(h.calls[0]).toEqual({ do: "hint", managerId: M, page: expect.any(String), turn: 1, text: "buka Safari" });
  });

  test.each(["buka Safari lalu", "", "  ", "...", "eh", "Tolong buka.", "please CLICK!"])("%p sends nothing", (text) => {
    const h = setup();
    for (const ms of [HINT_MS, GO_MS, 10_000]) h.beat(text, ms);
    expect(h.calls).toEqual([]);
  });

  test("no live words: nothing", () => {
    const h = setup();
    h.q.beat({ text: "buka Safari", textAt: null, quietMs: GO_MS });
    expect(h.calls).toEqual([]);
  });

  test("a whole order after a connector goes", () => {
    const h = setup();
    h.beat("buka Safari lalu cari resep soto", HINT_MS);
    h.beat("buka Safari lalu cari resep soto", GO_MS);
    expect(h.sent()).toEqual(["hint1", "go1"]);
  });

  test("speaking on drops, the next pause asks with the longer words and a higher number", () => {
    const h = setup();
    h.beat("buka Safari", 500);
    h.beat("buka Safari", 0);
    h.beat("buka Safari", 100);
    h.beat("buka Safari di Mac", HINT_MS);
    expect(h.sent()).toEqual(["hint1", "drop1", "hint2"]);
    expect(h.calls.at(-1)!.text).toBe("buka Safari di Mac");
  });

  test("a slow beat that skipped his speech still drops", () => {
    const h = setup();
    h.beat("buka Safari", 700);
    h.beat("buka Safari", 500);
    expect(h.sent()).toEqual(["hint1", "drop1", "hint2"]);
  });

  test("changed words ask again at once; go carries the second", () => {
    const h = setup();
    h.beat("mode gelas", HINT_MS);
    h.beat("mode gelap", 600);
    h.beat("mode gelap", GO_MS);
    expect(h.sent()).toEqual(["hint1", "hint2", "go2"]);
    expect(h.calls.at(-1)!.text).toBe("mode gelap");
  });

  test("words that turn unfinished before go throw the hint away", () => {
    const h = setup();
    h.beat("buka Safari", HINT_MS);
    h.beat("buka Safari lalu", 600);
    h.beat("buka Safari lalu", GO_MS);
    expect(h.sent()).toEqual(["hint1", "drop1"]);
  });

  test("a late first beat: hint and go in that order", () => {
    const h = setup();
    h.beat("buka Safari", 1_000);
    expect(h.sent()).toEqual(["hint1", "go1"]);
  });

  test("3,000 characters pass unchanged", () => {
    const h = setup();
    const long = "kata ".repeat(600).trim() + "s";
    h.beat(long, GO_MS);
    expect(h.calls.map((c) => c.text)).toEqual([long, long]);
  });
});

describe("the answer", () => {
  test("pass: told once, the same words are not asked again, more words are", async () => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    await h.answer("pass");
    h.beat("buka Safari", 1_500);
    h.beat("Buka Safari.", 2_000);
    expect(h.outs).toEqual([{ kind: "pass", mac: "Mac" }]);
    expect(h.sent()).toEqual(["hint1", "go1"]);
    h.beat("buka Safari", 0);
    h.beat("buka Safari sekarang", HINT_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "hint2"]);
  });

  test.each(["say", "steps"] as const)("%s: nothing more is asked until reset", async (kind) => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    await h.answer(kind);
    h.beat("buka Safari", 2_000);
    h.beat("buka Notes", 0);
    h.beat("buka Notes", GO_MS);
    expect(h.outs.map((o) => o.kind)).toEqual([kind]);
    expect(h.sent()).toEqual(["hint1", "go1"]);
    h.q.reset();
    h.beat("buka Notes", HINT_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "hint2"]);
  });

  test("speaking after go: one drop, nothing new while waiting, the answer decides", async () => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    h.beat("buka Safari", 0);
    h.beat("buka Safari", 100);
    h.beat("buka Safari dan Notes", GO_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "drop1"]);
    await h.answer("steps");
    expect(h.outs.map((o) => o.kind)).toEqual(["steps"]);
  });

  test("pass to a dropped go: the next beat of the pause may ask", async () => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    h.beat("buka Safari", 0);
    await h.answer("pass");
    h.beat("buka Safari", HINT_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "drop1", "hint2"]);
  });

  test("a rejected go: pass once and a leave", async () => {
    const h = setup({ reject: ["go"] });
    h.beat("buka Safari", GO_MS);
    await flush();
    h.beat("buka Safari", 1_500);
    expect(h.outs).toEqual([{ kind: "pass", mac: "" }]);
    expect(h.sent()).toEqual(["hint1", "go1", "leave1"]);
  });

  test("a go rejected after he spoke on: the longer sentence is not asked", async () => {
    const h = setup({ reject: ["go"] });
    h.beat("buka Safari", GO_MS);
    h.beat("buka Safari", 0);
    await flush();
    h.beat("buka Safari dan Notes", GO_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "drop1", "leave1"]);
  });

  test("a go too late after he spoke on: the longer sentence is not asked", () => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    h.beat("buka Safari", 0);
    h.pass(ANSWER_MS);
    h.beat("buka Safari dan Notes", GO_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "drop1", "leave1"]);
  });

  test("a go rejected while he is silent: nothing more until reset", async () => {
    const h = setup({ reject: ["go"] });
    h.beat("buka Safari", GO_MS);
    await flush();
    h.beat("buka Safari", 0);
    h.beat("buka Safari dan Notes", GO_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "leave1"]);
    h.q.reset();
    h.beat("buka Notes", HINT_MS);
    expect(h.sent()).toEqual(["hint1", "go1", "leave1", "hint2"]);
  });

  test("a rejected hint and drop are silent", async () => {
    const h = setup({ reject: ["hint", "drop"] });
    h.beat("buka Safari", HINT_MS);
    h.beat("buka Safari", 0);
    await flush();
    expect(h.outs).toEqual([]);
  });

  test("no answer in 4 s: pass once, the late answer changes nothing", async () => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    h.pass(ANSWER_MS - 1);
    h.beat("buka Safari", 4_000);
    expect(h.outs).toEqual([]);
    h.pass(1);
    h.beat("buka Safari", 4_800);
    h.beat("buka Safari", 4_900);
    await h.answer("steps");
    expect(h.outs).toEqual([{ kind: "pass", mac: "" }]);
    expect(h.sent()).toEqual(["hint1", "go1", "leave1"]);
  });

  test("after reset an answer is ignored, and reset twice drops once", async () => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    h.q.reset();
    h.q.reset();
    await h.answer("say");
    expect(h.outs).toEqual([]);
    expect(h.sent()).toEqual(["hint1", "go1", "drop1"]);
  });
});

test("every conversation has its own page id, kept for all its calls", () => {
  const a = setup(), b = setup();
  for (const h of [a, b]) {
    h.beat("buka Safari", GO_MS);
    h.q.reset();
  }
  const pages = (h: typeof a) => new Set(h.calls.map((c) => c.page));
  expect(a.calls.length).toBeGreaterThan(1);
  expect(pages(a).size).toBe(1);
  expect(pages(b).size).toBe(1);
  expect([...pages(a)][0]).not.toBe([...pages(b)][0]);
});

describe("the verdict on a turn's words (T-2469)", () => {
  const never = () => new Promise<void>(() => {});

  test("hold is a pass that says no: not asked again, and speaking on or new words open it again", async () => {
    const h = setup();
    expect(h.q.judged()).toBe("none");
    h.beat("mau kopi", GO_MS);
    await h.answer("hold");
    expect(h.q.judged()).toBe("hold");
    h.beat("mau kopi.", 2_000);
    expect(h.sent()).toEqual(["hint1", "go1"]);
    h.beat("mau kopi", 0);
    expect(h.q.judged()).toBe("none");
    h.beat("mau kopi", GO_MS);
    await h.answer("pass");
    expect(h.q.judged()).toBe("pass");
    h.beat("mau kopi atau teh", 2_100); // late words, same pause
    expect(h.q.judged()).toBe("none");
  });

  test.each(["say", "steps"] as const)("%s passes the whole turn, whatever he says on", async (kind) => {
    const h = setup();
    h.beat("buka Safari", GO_MS);
    await h.answer(kind);
    h.beat("buka Safari", 0);
    h.beat("buka Safari kata dia", GO_MS);
    await h.q.judge("buka Safari kata dia");
    expect(h.q.judged()).toBe("pass");
    expect(h.sent()).toEqual(["hint1", "go1"]);
    h.q.reset();
    expect(h.q.judged()).toBe("none");
  });

  test("an answer to words he has spoken on after judges nothing", async () => {
    const h = setup();
    h.beat("jadi kemarin", GO_MS);
    h.beat("jadi kemarin", 0);
    await h.answer("hold");
    expect(h.q.judged()).toBe("none");
  });

  test("a go that fails, or nobody judged in time, is late", async () => {
    const h = setup({ reject: ["go"] });
    h.beat("mau kopi", GO_MS);
    await flush();
    expect(h.q.judged()).toBe("late");
    await h.q.judge("mau kopi");
    expect(h.sent()).toEqual(["hint1", "go1", "leave1"]);
  });

  test("judge asks once, and lets an open hint with the same words go", async () => {
    const h = setup({ wait: never });
    h.beat("mau kopi", HINT_MS);
    const done = h.q.judge("Mau kopi.");
    expect(h.sent()).toEqual(["hint1", "go1"]);
    await h.answer("hold");
    await done;
    expect(h.q.judged()).toBe("hold");
    await h.q.judge("Mau kopi.");
    expect(h.sent()).toEqual(["hint1", "go1"]);
  });

  test("judge asks about the final words when the hint had others", async () => {
    const h = setup({ wait: never });
    h.beat("mau kopi", HINT_MS);
    const done = h.q.judge("mau kopi atau teh");
    await h.answer("hold");
    await done;
    expect(h.calls.filter((c) => c.do === "go").map((c) => c.text)).toEqual(["mau kopi atau teh"]);
  });

  test("judge waits JUDGE_MS, then it is late and a later answer changes nothing", async () => {
    const waits: { ms: number; done: () => void }[] = [];
    const h = setup({ wait: (ms) => new Promise((done) => { waits.push({ ms, done }); }) });
    const done = h.q.judge("mau kopi");
    await flush();
    expect(waits.map((w) => w.ms)).toEqual([JUDGE_MS]);
    waits[0]!.done();
    await done;
    expect(h.q.judged()).toBe("late");
    expect(h.sent()).toEqual(["hint1", "go1", "leave1"]);
    await h.answer("hold");
    expect(h.q.judged()).toBe("late");
  });

  test.each([[["hold"], "hold"], [["pass"], "late"], [["hold", "pass"], "late"]] as const)("late words in the same pause, after %p, get no answer: %p", async (before, want) => {
    const reject: QuickCall["do"][] = [];
    const h = setup({ reject });
    let text = "mau kopi";
    for (const kind of before) {
      h.beat((text += " lagi"), GO_MS);
      await h.answer(kind);
    }
    reject.push("go");
    h.beat(`${text} atau teh`, 2_000);
    await flush();
    expect(h.q.judged()).toBe(want);
    h.q.reset(); // the next turn begins without it
    h.beat("buka Safari", GO_MS);
    await flush();
    expect(h.q.judged()).toBe("late");
  });
});

describe("stop words", () => {
  test("only while something moves, sent once", () => {
    const h = setup();
    expect(h.q.heard("berhenti dulu")).toBeNull();
    expect(h.calls).toEqual([]);
    h.q.moving(true);
    expect(h.q.heard("buka Safari")).toBeNull();
    expect(h.q.heard("berhenti dulu")).toBe("stop");
    expect(h.q.heard("berhenti dulu")).toBe("stop");
    expect(h.sent()).toEqual(["stop0"]);
    h.q.moving(false);
    h.q.moving(true);
    expect(h.q.heard("Batal, ya.")).toBe("stop");
    expect(h.sent()).toEqual(["stop0", "stop0"]);
  });

  test("a stop that failed is sent again", async () => {
    const h = setup({ reject: ["stop"] });
    h.q.moving(true);
    h.q.heard("stop");
    await flush();
    h.q.heard("stop");
    expect(h.sent()).toEqual(["stop0", "stop0"]);
  });
});
