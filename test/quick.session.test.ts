import { describe, expect, test } from "bun:test";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { Exit } from "../src/host/chat.process.ts";
import { createQuickSession, type QuickChild } from "../src/server/quick.session.ts";

class FakeChild implements QuickChild {
  sent: string[] = [];
  interrupts = 0;
  stops = 0;
  interruptAnswer: "ack" | "signal" | "exited" = "ack";
  private events = new Set<(e: UiEvent) => void>();
  private exits = new Set<(exit: Exit, open: []) => void>();

  constructor(readonly argv: string[], readonly env: Record<string, string>) {}
  images: (readonly unknown[])[] = [];
  send(text: string, _uuid: string, images: readonly unknown[] = []): void {
    this.sent.push(text);
    this.images.push(images);
  }
  async interrupt() {
    this.interrupts++;
    return this.interruptAnswer;
  }
  async stop(): Promise<Exit> {
    this.stops++;
    return { code: 0, signal: null, reason: "stopped", stderrTail: "" } as Exit;
  }
  onEvent(cb: (e: UiEvent) => void) {
    this.events.add(cb);
    return () => void this.events.delete(cb);
  }
  onExit(cb: (exit: Exit, open: []) => void) {
    this.exits.add(cb);
    return () => void this.exits.delete(cb);
  }

  delta(text: string, kind: "text" | "thinking" = "text"): void {
    for (const cb of this.events) cb({ type: "delta", msgId: "m", kind, text });
  }
  end(error?: string, costUsd = 0): void {
    const e: UiEvent = {
      type: "turn_end", subtype: error ? "error_during_execution" : "success", isError: !!error, costUsd, durationMs: 1,
      terminalReason: null, userMessageUuid: null, ...(error ? { error: { text: error, errors: [] } } : {}),
    };
    for (const cb of this.events) cb(e);
  }
  exit(): void {
    for (const cb of this.exits) cb({ code: 1, signal: null, reason: "crash", stderrTail: "" } as unknown as Exit, []);
  }
}

function harness(opts: { spawnThrows?: boolean } = {}) {
  const children: FakeChild[] = [];
  const logs: string[] = [];
  const records: { start: unknown[]; ends: { why: string | null; costUsd: number | null }[] }[] = [];
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const session = createQuickSession({
    claudeBin: () => "claude",
    model: () => "m1",
    system: "SYS",
    cwd: () => "/empty",
    env: () => ({ HOME: "/h" }),
    spawn: (argv, o) => {
      if (opts.spawnThrows) throw new Error("not installed");
      const c = new FakeChild(argv, o.env);
      children.push(c);
      return c;
    },
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => void (timers = timers.filter((t) => t !== h)),
    log: (text) => void logs.push(text),
    record: (...start) => {
      const r: (typeof records)[number] = { start, ends: [] };
      records.push(r);
      return (end) => void r.ends.push(end);
    },
  });
  const ends = () => records.map((r) => r.ends);
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers.filter((t) => t.at <= now)) {
      if (!timers.includes(t)) continue;
      timers = timers.filter((x) => x !== t);
      t.fn();
    }
  };
  const ask = (prompt = "q", picture?: string) => {
    const texts: string[] = [];
    return { texts, result: session.ask(prompt, (t) => void texts.push(t), picture) };
  };
  return { session, children, logs, records, ends, advance, ask, child: (i = children.length - 1) => children[i]! };
}

const once = (why: string | null, costUsd: number | null) => [{ why, costUsd }];

describe("quick session on the work log", () => {
  test("each good turn costs what it added to the total; no words are recorded", async () => {
    const h = harness();
    const a = h.ask("secret");
    h.child().delta("answer");
    h.child().end(undefined, 0.01);
    h.ask("more");
    h.child().end(undefined, 0.016);
    await a.result;
    expect(h.records.map((r) => r.start)).toEqual([["voice_command", "m1", 10_000], ["voice_command", "m1", 10_000]]);
    expect(h.records[0]!.ends).toEqual(once(null, 0.01));
    expect(h.records[1]!.ends[0]!.costUsd).toBeCloseTo(0.006);
    expect(JSON.stringify(h.records)).not.toMatch(/secret|answer/);
  });

  test("an interrupted turn ends as worked, with its cost; a replaced waiting question has no record", async () => {
    const h = harness();
    h.ask("one");
    h.session.interrupt();
    h.ask("two");
    h.ask("three");
    h.child().end("interrupted", 0.002);
    expect(h.child().sent).toEqual(["one", "three"]);
    expect(h.ends()).toEqual([once(null, 0.002), []]);
  });

  test("no first text in time is a timeout, whether the turn ends or not", async () => {
    const h = harness();
    h.ask();
    h.advance(2_500);
    h.child().end("interrupted", 0.003);
    h.ask();
    h.advance(2_500);
    h.advance(7_500);
    expect(h.ends()).toEqual([once("timeout", 0.003), once("timeout", null)]);
  });

  test("the watchdog, an exit and a stop each end the record once, without a cost", async () => {
    const h = harness();
    h.ask();
    h.child().delta("x");
    h.advance(10_000);
    h.ask();
    h.child().exit();
    h.child().exit();
    h.ask();
    await h.session.stop();
    await h.session.stop();
    expect(h.ends()).toEqual([once("timeout", null), once("other", null), once(null, null)]);
  });

  test("a question with a purpose of its own is recorded under it, the next one as always", async () => {
    const h = harness();
    void h.session.ask("name", () => {}, undefined, "answer_at_once");
    h.child().end();
    h.ask();
    expect(h.records.map((r) => r.start[0])).toEqual(["answer_at_once", "voice_command"]);
  });

  test("an error turn is recorded by its kind", () => {
    const h = harness();
    h.ask();
    h.child().end("usage limit reached");
    expect(h.ends()).toEqual([once("limit", 0)]);
  });

  test("a new child's cost counts from 0", () => {
    const h = harness();
    for (let i = 1; i <= 21; i++) {
      h.ask();
      h.child().end(undefined, i <= 20 ? i : 0.5);
    }
    expect(h.children).toHaveLength(2);
    expect(h.records[20]!.ends).toEqual(once(null, 0.5));
  });
});

describe("quick session", () => {
  test("hands the deltas on in order and ends done, in a sealed low-effort child", async () => {
    const h = harness();
    h.session.start();
    h.session.start();
    const a = h.ask("mail @/etc/hosts");
    h.child().delta("SAY ");
    h.child().delta("hello");
    h.child().end();
    expect(await a.result).toBe("done");
    expect(a.texts).toEqual(["SAY ", "hello"]);
    expect(h.children).toHaveLength(1);
    const { argv, env, sent } = h.child();
    expect(argv.slice(0, 4)).toEqual(["claude", "-p", "--model", "m1"]);
    expect(argv).toEqual(expect.arrayContaining(["--include-partial-messages", "--strict-mcp-config", "--no-session-persistence"]));
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("");
    expect(argv).not.toContain("--bare");
    expect(env).toEqual({ HOME: "/h", MAX_THINKING_TOKENS: "0" });
    expect(sent[0]).not.toContain("@");
  });

  test("a new question drops the old one and waits for its turn to end", async () => {
    const h = harness();
    const a = h.ask("one");
    const b = h.ask("two");
    expect(await a.result).toBe("dropped");
    expect(h.child().interrupts).toBe(1);
    expect(h.child().sent).toEqual(["one"]);
    h.child().delta("late");
    h.child().end("interrupted");
    expect(h.child().sent).toEqual(["one", "two"]);
    h.child().delta("new");
    h.child().end();
    expect(await b.result).toBe("done");
    expect(a.texts).toEqual([]);
    expect(b.texts).toEqual(["new"]);
    expect(h.children).toHaveLength(1);
  });

  test("interrupt drops the question and the child stays usable", async () => {
    const h = harness();
    const a = h.ask();
    h.session.interrupt();
    h.session.interrupt();
    expect(await a.result).toBe("dropped");
    h.child().end("interrupted");
    const b = h.ask();
    h.child().end();
    expect(await b.result).toBe("done");
    expect(h.child().interrupts).toBe(1);
    expect(h.children).toHaveLength(1);
  });

  test("no text in 2.5 s is one failure; thinking does not count and late text is not handed on", async () => {
    const h = harness();
    const a = h.ask();
    h.advance(2_000);
    h.child().delta("", "thinking");
    h.child().delta("hmm", "thinking");
    h.advance(500);
    h.child().delta("late");
    expect(await a.result).toBe("failed");
    expect(a.texts).toEqual([]);
    expect(h.child().interrupts).toBe(1);
  });

  test("a question with a picture carries it and has 6 s for its first text; none goes with the others or into a log", async () => {
    const h = harness();
    const a = h.ask("q", "UElD");
    expect(h.child().images).toEqual([[{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "UElD" } }]]);
    h.advance(5_900);
    h.child().delta("DONE");
    h.child().end();
    expect(await a.result).toBe("done");
    const b = h.ask("q", "UElD");
    h.advance(6_000);
    expect(await b.result).toBe("failed");
    h.child().end();
    const c = h.ask("q");
    expect(h.child().images.at(-1)).toEqual([]);
    h.advance(2_500);
    expect(await c.result).toBe("failed");
    expect(JSON.stringify([h.logs, h.records])).not.toContain("UElD");
  });

  test("the wait for an earlier turn counts, and a turn that never ends gets the child replaced", async () => {
    const h = harness();
    h.ask("one");
    h.session.interrupt();
    const b = h.ask("two");
    h.advance(2_500);
    expect(await b.result).toBe("failed");
    expect(h.child(0).sent).toEqual(["one"]);
    h.advance(7_500);
    expect(h.children).toHaveLength(2);
    expect(h.child(0).stops).toBe(1);
  });

  test("a turn with text that does not end in 10 s fails", async () => {
    const h = harness();
    const a = h.ask();
    h.child().delta("x");
    h.advance(10_000);
    expect(await a.result).toBe("failed");
    expect(h.child(0).stops).toBe(1);
    expect(h.children).toHaveLength(2);
  });

  test("an exit mid-turn fails, and the next question starts a new child", async () => {
    const h = harness();
    const a = h.ask();
    h.child().exit();
    expect(await a.result).toBe("failed");
    const b = h.ask();
    expect(h.children).toHaveLength(2);
    h.child().end();
    expect(await b.result).toBe("done");
  });

  test("an interrupt answered by a signal counts as an exit and the waiting question moves to a new child", async () => {
    const h = harness();
    h.ask("one");
    h.child().interruptAnswer = "signal";
    const b = h.ask("two");
    await Promise.resolve();
    await Promise.resolve();
    h.child(0).exit();
    expect(h.children).toHaveLength(2);
    expect(h.child(1).sent).toEqual(["two"]);
    h.child(1).end();
    expect(await b.result).toBe("done");
    expect(h.logs).toHaveLength(1);
  });

  test("a turn that ends with an error fails; only the kind of the cause is logged", async () => {
    const h = harness();
    const a = h.ask("secret words");
    h.child().end("429 rate limit: secret words");
    expect(await a.result).toBe("failed");
    expect(h.logs.join()).toContain("(limit)");
    expect(h.logs.join()).not.toContain("secret");
    h.ask();
    expect(h.children).toHaveLength(2);
  });

  test("after 20 turns the next child is started at once", async () => {
    const h = harness();
    h.session.start();
    for (let i = 0; i < 20; i++) {
      expect(h.children).toHaveLength(1);
      const a = h.ask();
      h.child().end();
      expect(await a.result).toBe("done");
    }
    expect(h.children).toHaveLength(2);
    expect(h.child(0).stops).toBe(1);
  });

  test("the question that cuts a side question does not wait for a new child as well; the child goes after it", async () => {
    const h = harness();
    for (let i = 0; i < 19; i++) {
      h.ask();
      h.child().end();
    }
    void h.session.ask("name", () => {}, undefined, "answer_at_once");
    const voice = h.ask("voice");
    h.child().end("interrupted");
    expect([h.children.length, h.child().sent.at(-1)]).toEqual([1, "voice"]);
    h.child().end();
    expect(await voice.result).toBe("done");
    expect([h.children.length, h.child(0).stops]).toEqual([2, 1]);
  });

  test("up tells whether a child is there", async () => {
    const h = harness();
    expect(h.session.up()).toBe(false);
    h.session.start();
    expect(h.session.up()).toBe(true);
    h.child().exit();
    expect(h.session.up()).toBe(false);
    h.session.start();
    await h.session.stop();
    expect(h.session.up()).toBe(false);
  });

  test("three exits in a row pause starting for 60 s", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      const a = h.ask();
      h.child().exit();
      expect(await a.result).toBe("failed");
    }
    expect(await h.ask().result).toBe("failed");
    h.session.start();
    expect(h.children).toHaveLength(3);
    h.advance(60_000);
    h.ask();
    expect(h.children).toHaveLength(4);
  });

  test("stop drops the running question, ends the child, can be done twice, and ask starts again", async () => {
    const h = harness();
    const a = h.ask();
    await h.session.stop();
    await h.session.stop();
    expect(await a.result).toBe("dropped");
    expect(h.child().stops).toBe(1);
    const b = h.ask();
    h.child().end();
    expect(await b.result).toBe("done");
    expect(h.children).toHaveLength(2);
  });

  test("a claude that cannot be started fails the question", async () => {
    const h = harness({ spawnThrows: true });
    expect(await h.ask().result).toBe("failed");
    expect(h.logs.join()).toContain("not installed");
  });
});
