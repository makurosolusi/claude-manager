import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mapLine, newMapState } from "../src/host/chat.events.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "stream-json");

const results = async (name: string) => {
  const text = await Bun.file(join(FIXTURES, name)).text();
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((j) => j.type === "result");
};

describe("turn_end models", () => {
  test("real compact capture: per-turn delta, not the cumulative modelUsage", async () => {
    const st = newMapState();
    const [turn, compact] = (await results("compact.jsonl")).map((r) => mapLine(r, st));
    expect(turn).toMatchObject({ type: "turn_end", models: [{ model: "claude-haiku-5-5", costUsd: 0.0031774000000000004, inputTokens: 2, outputTokens: 4 }] });
    // The /compact result's cumulative modelUsage says 2000 input tokens; the turn's own share is 1998.
    expect(compact).toMatchObject({ models: [{ model: "claude-haiku-5-5", costUsd: 0.000870895, inputTokens: 1998, outputTokens: 931 }] });
  });

  test("synthetic: several models, optional tokens left out when not numbers", () => {
    const e = mapLine({
      type: "result", subtype: "success", total_cost_usd: 1,
      model_usage_since_last_result: { "m-a": { costUSD: 0.08, inputTokens: 10 }, "m-b": { costUSD: "x" } },
    });
    // toEqual treats an undefined-valued key as absent, so also check the keys directly.
    const models = e?.type === "turn_end" ? e.models : undefined;
    expect(models).toEqual([{ model: "m-a", costUsd: 0.08, inputTokens: 10 }, { model: "m-b", costUsd: 0 }]);
    expect(Object.keys(models![0]!)).toEqual(["model", "costUsd", "inputTokens"]);
    expect(Object.keys(models![1]!)).toEqual(["model", "costUsd"]);
  });

  test("no model_usage_since_last_result, or an empty one: no models key", () => {
    for (const extra of [{}, { model_usage_since_last_result: {} }, { model_usage_since_last_result: null }]) {
      const e = mapLine({ type: "result", subtype: "success", total_cost_usd: 0.5, ...extra });
      expect(e).toMatchObject({ type: "turn_end", costUsd: 0.5 });
      expect(Object.keys(e!)).not.toContain("models");
    }
  });
});

describe("rate_limit_event", () => {
  // Real 2.1.332 capture (dist/qa live-compact), with uuid and session_id removed.
  const REAL = {
    type: "rate_limit_event",
    rate_limit_info: {
      status: "allowed", resetsAt: 1795993200, rateLimitType: "seven_day", overageStatus: "rejected",
      overageDisabledReason: "org_level_disabled", isUsingOverage: false,
      unifiedWindows: { seven_day: { utilization: 0.63, resetsAt: 1795993200, status: "allowed" } },
    },
  };

  test("real line maps to window, used percent and ISO reset, with nothing else", () => {
    const e = mapLine(REAL);
    expect(e).toEqual({ type: "rate_limit", window: "seven_day", usedPct: 63, resetsAt: new Date(1795993200 * 1000).toISOString() });
  });

  test("synthetic: no unified window falls back to the top-level resetsAt and omits usedPct", () => {
    const e = mapLine({ type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", resetsAt: 1795993200 } });
    expect(e).toEqual({ type: "rate_limit", window: "five_hour", resetsAt: new Date(1795993200 * 1000).toISOString() });
  });

  test("synthetic: a line naming no window is unknown, not an event", () => {
    const st = newMapState();
    expect(mapLine({ type: "rate_limit_event", rate_limit_info: { status: "allowed" } }, st)).toBeNull();
    expect(st.unknown).toBe(1);
  });
});
