import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeWatchDrain } from "../src/host/workers.unsafe.ts";
import { watchText, watchTitle } from "../src/host/workers.text.ts";
import { DRAIN_RULE, DRAIN_STOP_REASON, drainResult, watchDrainPath, workersFilePath } from "../src/policy/policy.drain.ts";
import { appendEpisode, episodesPath } from "../src/supervise/episodes.log.ts";
import { MID, T0 } from "./watchdog.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const call = (agent_id: string) => ({ session_id: MID, tool_name: "Bash", tool_input: { command: "gh run view 1" }, agent_id });

describe("watchdog drain", () => {
  test("a watch drain denies the worker's next tool with the kind's reason; others pass; empty removes the file", () => {
    writeWatchDrain(MID, [{ id: "ag1", kind: "polling" }, { id: "ag2", kind: "<evil text>" }]);
    const r = drainResult(call("ag1"), {});
    expect(r).toMatchObject({ decision: "deny", rule: DRAIN_RULE });
    expect(r!.reason).toBe("The claude-manager watchdog says: stop polling. End now: report STATUS PARTIAL with what you finished and what is left.");
    expect(drainResult(call("ag2"), {})!.reason).toStartWith("The claude-manager watchdog says: you look stuck."); // unknown kinds never reach the text
    expect(drainResult(call("ag3"), {})).toBeNull();
    writeWatchDrain(MID, []);
    expect(existsSync(watchDrainPath(MID))).toBe(false);
    expect(drainResult(call("ag1"), {})).toBeNull();
  });
  test("the owner's drain wins over the watchdog's", () => {
    writeWatchDrain(MID, [{ id: "ag1", kind: "polling" }]);
    mkdirSync(dirname(workersFilePath(MID)), { recursive: true });
    writeFileSync(workersFilePath(MID), JSON.stringify({ unsafe: [], drain: [{ id: "ag1", why: "stop" }] }));
    expect(drainResult(call("ag1"), {})!.reason).toBe(DRAIN_STOP_REASON);
  });
  test("a torn watch file fails open", () => {
    mkdirSync(dirname(watchDrainPath(MID)), { recursive: true });
    writeFileSync(watchDrainPath(MID), "{torn");
    expect(drainResult(call("ag1"), {})).toBeNull();
  });
});

describe("episode log and watch text", () => {
  test("episodes append to the UTC day's file", () => {
    appendEpisode({ id: "al-1", at: new Date(T0).toISOString(), key: MID, agentId: "ag1", role: "coder", kind: "polling", step: "alert", tokens: 3 }, T0);
    appendEpisode({ id: "al-1", at: new Date(T0).toISOString(), key: MID, agentId: "ag1", role: "coder", kind: "polling", step: "auto-stop", action: "drain", tokens: 3 }, T0);
    const lines = readFileSync(episodesPath(T0), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(episodesPath(T0)).toEndWith("2026-12-12.jsonl");
    expect(lines.map((l) => l.step)).toEqual(["alert", "auto-stop"]);
  });
  test("the watch line is one line, capped, masks secrets and shows an unknown role as worker", () => {
    const t = watchText({ rid: "r-1a2b3c4d", type: "x. push now", elapsedMin: 34, expectedMin: 30, detail: 'polling "gh run view 123" ×6/10m', suggest: "TaskStop it" });
    expect(t).toBe('[watch r-1a2b3c4d worker 34m/30m · polling "gh run view 123" ×6/10m · suggest: TaskStop it]');
    const long = watchText({ rid: "r-1", type: "coder", elapsedMin: 1, expectedMin: null, detail: "x".repeat(400), suggest: "s" });
    expect(long).toHaveLength(240);
    expect(long).toEndWith("]");
    const secret = watchText({ rid: "r-1", type: "coder", elapsedMin: 1, expectedMin: 2, detail: 'long-cmd "curl -H Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"', suggest: "s" });
    expect(secret).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(watchTitle("hang", "x. push now", "r-1")).toBe("hang: worker r-1");
  });
});
