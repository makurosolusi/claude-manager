import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loopFindings, LOOP_SAME_FAIL, LOOP_STEPS } from "../src/supervise/loop.guard.ts";
import { newWatchState, observe, stepsSinceProgress } from "../src/supervise/watchdog.detect.ts";
import { readTrace, type TraceEvent } from "../src/supervise/worker.trace.ts";
import { useTempHome } from "./test.home.ts";
import { T0 } from "./watchdog.fixture.ts";

useTempHome();
let n = 0;
type Call = { name?: string; cmd?: string; path?: string; q?: string; edit?: boolean };
const call = (c: Call): TraceEvent[] => {
  const id = `t${++n}`;
  return [{ kind: "call", seq: n, id, name: c.name ?? "Bash", edit: c.edit ?? false, ts: T0 + n, ...(c.cmd ? { cmd: c.cmd } : {}), ...(c.path ? { path: c.path } : {}), ...(c.q ? { q: c.q } : {}) }];
};
const fail = (cmd: string, text: string): TraceEvent[] => {
  const [c] = call({ cmd });
  return [c!, { kind: "result", id: (c as { id: string }).id, isError: true, exit: 1, text, ts: T0 + n }];
};
const feed = (s: ReturnType<typeof newWatchState>, ...evs: TraceEvent[][]) => observe(s, { events: evs.flat(), offset: 1, seq: n }, T0 + 1000);
const fresh = () => {
  const s = newWatchState(T0);
  s.fresh = false;
  return s;
};

describe("what counts as progress", () => {
  test("text alone is not progress; an edit is", () => {
    const s = fresh();
    feed(s, call({ cmd: "ls" }), call({ cmd: "ls" }), [{ kind: "text", text: "thinking about it", ts: T0 }]);
    expect(stepsSinceProgress(s)).toBe(1);
    feed(s, call({ name: "Edit", path: "a.ts", edit: true }));
    expect(stepsSinceProgress(s)).toBe(0);
  });

  test("a new command, Read path, Grep query and Web query are progress; repeating them is not", () => {
    const s = fresh();
    feed(s, call({ cmd: "bun test" }), call({ name: "Read", path: "a.ts" }), call({ name: "Grep", q: "foo" }), call({ name: "WebSearch", q: "bar" }));
    expect(stepsSinceProgress(s)).toBe(0);
    feed(s, call({ cmd: "cd x && bun test" }), call({ name: "Read", path: "a.ts" }), call({ name: "Grep", q: "foo" }), call({ name: "WebSearch", q: "bar" }));
    expect(stepsSinceProgress(s)).toBe(4);
    feed(s, call({ name: "Grep", q: "other" }));
    expect(stepsSinceProgress(s)).toBe(0);
  });

  test("a check that fails with a changed signature is progress; the same signature is not", () => {
    const s = fresh();
    feed(s, fail("bun test", "FAIL a.test.ts 3 failed"));
    feed(s, fail("bun test", "FAIL a.test.ts 5 failed")); // digits ignored: same signature
    expect(stepsSinceProgress(s)).toBe(1);
    feed(s, fail("bun test", "error: cannot find module x"));
    expect(stepsSinceProgress(s)).toBe(0);
  });

  test("the trace keeps a Grep pattern and a search query as `q`", () => {
    const path = join(process.env.HOME!, "w.jsonl");
    const line = (name: string, input: object) => JSON.stringify({ type: "assistant", message: { id: `m${name}`, content: [{ type: "tool_use", id: `u${name}`, name, input }] } });
    writeFileSync(path, `${line("Grep", { pattern: "needle", path: "src" })}\n${line("WebSearch", { query: "bun docs" })}\n`);
    const calls = readTrace(path).events.filter((e) => e.kind === "call");
    expect(calls.map((c) => (c as { q?: string }).q)).toEqual(["needle", "bun docs"]);
  });
});

describe("loop triggers", () => {
  test(`${LOOP_STEPS} steps without progress is loop 1, then the counters start over`, () => {
    const s = fresh();
    feed(s, call({ cmd: "ls" }));
    for (let i = 0; i < LOOP_STEPS - 1; i++) feed(s, call({ cmd: "ls" }));
    expect(loopFindings(s)).toEqual([]);
    feed(s, call({ cmd: "ls" }));
    const [f] = loopFindings(s);
    expect(f).toMatchObject({ kind: "loop", clear: false, replan: 1 });
    expect(loopFindings(s)).toEqual([]);
    expect(stepsSinceProgress(s)).toBe(0);
  });

  test(`the same command failing ${LOOP_SAME_FAIL} times with one signature is a loop before the step limit`, () => {
    const s = fresh();
    for (let i = 0; i < LOOP_SAME_FAIL; i++) feed(s, fail("bun test", "FAIL same"));
    expect(loopFindings(s)[0]).toMatchObject({ kind: "loop", replan: 1, detail: expect.stringContaining("failed 3 times") });
  });

  test("loop 2 carries replan 2; loop 3 is clear (drain) and stays", () => {
    const s = fresh();
    const loop = () => {
      for (let i = 0; i <= LOOP_STEPS; i++) feed(s, call({ cmd: "ls" }));
      return loopFindings(s)[0]!;
    };
    expect(loop().replan).toBe(1);
    expect(loop().replan).toBe(2);
    const third = loop();
    expect(third).toMatchObject({ clear: true });
    expect(third.replan).toBeUndefined();
    expect(loopFindings(s)[0]).toMatchObject({ clear: true });
  });
});
