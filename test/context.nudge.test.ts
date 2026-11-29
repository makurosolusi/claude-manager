import { describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beatDir } from "../src/policy/heartbeat.ts";
import { contextNudge, newestUsage, NUDGE_GROWTH_BYTES } from "../src/policy/context.nudge.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const MODEL = "claude-sonnet-4-5"; // test-only: a 200k-window model
const WINDOW = 200_000;
const PAD = "x".repeat(NUDGE_GROWTH_BYTES + 1024); // one growth step past the read threshold

const assistant = (pct: number, o: Record<string, unknown> = {}) => JSON.stringify({
  type: "assistant", isSidechain: false,
  message: { model: MODEL, usage: { input_tokens: 1000, cache_creation_input_tokens: 1000, cache_read_input_tokens: (pct / 100) * WINDOW - 2000 } },
  ...o,
});
const transcript = () => join(ctx.home, "t.jsonl");
/** Grows the transcript past the threshold and ends it with an assistant line at `pct`. */
const grow = (pct: number) => appendFileSync(transcript(), `${JSON.stringify({ type: "user", pad: PAD })}\n${assistant(pct)}\n`);
const input = () => ({ session_id: "s1", transcript_path: transcript() });
const nudge = () => contextNudge(input(), {});

describe("contextNudge marker recovery", () => {
  test("a corrupt or null marker is treated as empty, noted once on stderr and rewritten", () => {
    for (const bad of ["null", "{nope"]) {
      writeFileSync(transcript(), "");
      grow(61);
      mkdirSync(beatDir("s1"), { recursive: true });
      writeFileSync(join(beatDir("s1"), "_context.json"), bad);
      const err = spyOn(process.stderr, "write").mockImplementation(() => true);
      expect(nudge()).toContain("~61%");
      expect(err.mock.calls.filter((c) => String(c[0]).includes("corrupt"))).toHaveLength(1);
      err.mockRestore();
      expect(JSON.parse(readFileSync(join(beatDir("s1"), "_context.json"), "utf8"))).toMatchObject({ band: 60, pct: 61 });
    }
  });
});

describe("contextNudge", () => {
  test("59 % says nothing; 61 % nudges once; 76 % and 91 % each nudge once", () => {
    writeFileSync(transcript(), "");
    grow(59);
    expect(nudge()).toBe("");
    grow(61);
    expect(nudge()).toBe("Context is at ~61% (122k of 200k). Delegate more to workers, write decisions and open tasks to memory now, and consider a fresh session after this step.");
    grow(62);
    expect(nudge()).toBe("");
    grow(76);
    expect(nudge()).toStartWith("Context is at ~76% (152k of 200k).");
    grow(91);
    expect(nudge()).toStartWith("Context is at ~91%");
    grow(92);
    expect(nudge()).toBe("");
  });

  test("a drop of more than 10 points below the last band re-arms it", () => {
    writeFileSync(transcript(), "");
    grow(76);
    expect(nudge()).toContain("~76%");
    grow(66); // 9 points under 75: still armed off
    grow(77);
    expect(nudge()).toBe("");
    grow(30); // compaction
    expect(nudge()).toBe("");
    grow(62);
    expect(nudge()).toContain("~62%");
  });

  test("under 256 KB of growth the transcript is not read again", () => {
    writeFileSync(transcript(), "");
    grow(10);
    expect(nudge()).toBe("");
    appendFileSync(transcript(), `${assistant(95)}\n`); // small growth: no read, no nudge
    expect(nudge()).toBe("");
    grow(95);
    expect(nudge()).toContain("~95%");
  });

  test("subagents, brain runs and inputs without a transcript get nothing and write no marker", () => {
    writeFileSync(transcript(), "");
    grow(95);
    expect(contextNudge({ ...input(), agent_id: "a1" }, {})).toBe("");
    expect(contextNudge(input(), { CLAUDE_MANAGER_BRAIN_RUN: "1" })).toBe("");
    expect(contextNudge({ session_id: "s1" }, {})).toBe("");
    expect(existsSync(join(ctx.app, "heartbeat", "s1", "_context.json"))).toBe(false);
  });

  test("a missing transcript throws (the hook logs one line and continues)", () => {
    expect(() => contextNudge({ session_id: "s1", transcript_path: join(ctx.home, "none.jsonl") }, {})).toThrow();
  });
});

describe("newestUsage", () => {
  test("skips sidechain lines and torn lines; newest main-thread assistant wins", () => {
    const text = [assistant(40), assistant(80, { isSidechain: true }), '{"type":"assist'].join("\n");
    expect(newestUsage(text)).toEqual({ tokens: 80_000, model: MODEL });
    expect(newestUsage('{"type":"user"}')).toBeNull();
  });
});
