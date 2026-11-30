import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beatDir } from "../src/policy/heartbeat.ts";
import { GROWTH_BYTES, newestUsage, noteContext } from "../src/policy/context.nudge.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const MODEL = "claude-sonnet-4-5"; // test-only: a 200k-window model
const WINDOW = 200_000;
const PAD = "x".repeat(GROWTH_BYTES + 1024); // one growth step past the read threshold

const assistant = (pct: number, o: Record<string, unknown> = {}) => JSON.stringify({
  type: "assistant", isSidechain: false,
  message: { model: MODEL, usage: { input_tokens: 1000, cache_creation_input_tokens: 1000, cache_read_input_tokens: (pct / 100) * WINDOW - 2000 } },
  ...o,
});
const transcript = () => join(ctx.home, "t.jsonl");
/** Grows the transcript past the threshold and ends it with an assistant line at `pct`. */
const grow = (pct: number) => appendFileSync(transcript(), `${JSON.stringify({ type: "user", pad: PAD })}\n${assistant(pct)}\n`);
const input = () => ({ session_id: "s1", transcript_path: transcript() });
const marker = () => JSON.parse(readFileSync(join(beatDir("s1"), "_context.json"), "utf8"));

describe("noteContext", () => {
  test("a corrupt or null marker is rewritten with the percentage", () => {
    for (const bad of ["null", "{nope"]) {
      writeFileSync(transcript(), "");
      grow(61);
      mkdirSync(beatDir("s1"), { recursive: true });
      writeFileSync(join(beatDir("s1"), "_context.json"), bad);
      noteContext(input(), {});
      expect(marker()).toEqual({ size: expect.any(Number), pct: 61 });
    }
  });

  test("under 256 KB of growth the transcript is not read again", () => {
    writeFileSync(transcript(), "");
    grow(10);
    noteContext(input(), {});
    appendFileSync(transcript(), `${assistant(95)}\n`);
    noteContext(input(), {});
    expect(marker().pct).toBe(10);
    grow(95);
    noteContext(input(), {});
    expect(marker().pct).toBe(95);
  });

  test("subagents, brain runs and inputs without a transcript write no marker; a missing transcript throws", () => {
    writeFileSync(transcript(), "");
    grow(95);
    noteContext({ ...input(), agent_id: "a1" }, {});
    noteContext(input(), { CLAUDE_MANAGER_BRAIN_RUN: "1" });
    noteContext({ session_id: "s1" }, {});
    expect(existsSync(join(ctx.app, "heartbeat", "s1", "_context.json"))).toBe(false);
    expect(() => noteContext({ session_id: "s1", transcript_path: join(ctx.home, "none.jsonl") }, {})).toThrow();
  });
});

test("no shipped text tells anyone to start over or that something is full", () => {
  const src = resolve(import.meta.dir, "..", "src");
  for (const f of new Bun.Glob("**/*.{ts,tsx,md}").scanSync(src)) {
    const text = readFileSync(join(src, f), "utf8").split("\n").map((l) => l.replace(/^\s*(?:\/?\*|\/\/).*|(?:^|\s)\/\/ .*|\/\*\*.*?\*\//g, "")).join("\n");
    expect([f, /fresh session|new session|is full/i.exec(text)?.[0]]).toEqual([f, undefined]);
  }
  expect(readFileSync(resolve(src, "..", "docs", "managers.md"), "utf8")).not.toMatch(/fresh session|new session|is full/i);
});

describe("newestUsage", () => {
  test("skips sidechain lines and torn lines; newest main-thread assistant wins", () => {
    const text = [assistant(40), assistant(80, { isSidechain: true }), '{"type":"assist'].join("\n");
    expect(newestUsage(text)).toEqual({ tokens: 80_000, model: MODEL });
    expect(newestUsage('{"type":"user"}')).toBeNull();
  });
});
