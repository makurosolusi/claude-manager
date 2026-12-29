import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beatDir } from "../src/policy/heartbeat.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { BRIEF_MAX_CHARS, BRIEF_TTL_MS, popBrief, popStash, stashBrief } from "../src/roles/spawn.brief.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const agentCall = (prompt: string, role = "coder", over: Partial<HookInput> = {}): HookInput => ({ session_id: "s1", tool_name: "Agent", tool_input: { prompt, subagent_type: role }, ...over });
const NOW = 1_800_000_000_000;

describe("brief stash / pop", () => {
  test("two parallel same-role spawns get their own brief, oldest first", () => {
    expect(stashBrief(agentCall("brief A"), {}, NOW)).toBe(true);
    expect(stashBrief(agentCall("brief B"), {}, NOW + 5)).toBe(true);
    expect(stashBrief(agentCall("tester brief", "tester"), {}, NOW + 6)).toBe(true);
    expect(popBrief("s1", "coder", NOW + 10)).toBe("brief A");
    expect(popBrief("s1", "coder", NOW + 11)).toBe("brief B");
    expect(popBrief("s1", "coder", NOW + 12)).toBeNull();
    expect(popBrief("s1", "tester", NOW + 12)).toBe("tester brief");
  });

  test("a brief older than the ttl is dropped, not matched to a later start", () => {
    stashBrief(agentCall("old"), {}, NOW);
    expect(popBrief("s1", "coder", NOW + BRIEF_TTL_MS + 1)).toBeNull();
    expect(readdirSync(join(beatDir("s1"), "briefs"))).toEqual([]);
  });

  test("a claimed brief is gone, and another session's briefs are untouched", () => {
    stashBrief(agentCall("mine"), {}, NOW);
    stashBrief(agentCall("theirs", "coder", { session_id: "s2" }), {}, NOW);
    expect(popBrief("s1", "coder", NOW)).toBe("mine");
    expect(popBrief("s2", "coder", NOW)).toBe("theirs");
  });

  test("what the worker is told travels beside the brief: masked, whole, and each start gets its own", () => {
    const long = `way A\n${"w ".repeat(400)}end`;
    stashBrief(agentCall("brief A"), {}, NOW, long);
    stashBrief(agentCall("brief B"), {}, NOW + 1, `key sk-ant-api03-${"a".repeat(40)}`);
    stashBrief(agentCall("brief C"), {}, NOW + 2);
    expect(popStash("s1", "coder", NOW + 3)).toEqual({ prompt: "brief A", tell: long });
    const b = popStash("s1", "coder", NOW + 3)!;
    expect(b.prompt).toBe("brief B");
    expect(b.tell).toStartWith("key ");
    expect(b.tell).not.toContain("a".repeat(40));
    expect(popStash("s1", "coder", NOW + 3)).toEqual({ prompt: "brief C", tell: "" });
    expect(popStash("s1", "coder", NOW + 3)).toBeNull();
  });

  test("the brief is masked and capped, saved 0600, and the call's tool_input is not modified", () => {
    const input = agentCall(`${"x".repeat(BRIEF_MAX_CHARS + 500)} sk-ant-api03-${"a".repeat(40)}`);
    const before = JSON.stringify(input);
    stashBrief(input, {}, NOW);
    expect(JSON.stringify(input)).toBe(before);
    const dir = join(beatDir("s1"), "briefs");
    const file = join(dir, readdirSync(dir)[0]!);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { prompt: string };
    expect(saved.prompt.length).toBeLessThanOrEqual(BRIEF_MAX_CHARS);
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(popBrief("s1", "coder", NOW)).toBe(saved.prompt);
  });

  test("other tools, a missing prompt or role, and an invalid session stash nothing", () => {
    expect(stashBrief({ session_id: "s1", tool_name: "Bash", tool_input: { prompt: "p", subagent_type: "coder" } }, {}, NOW)).toBe(false);
    expect(stashBrief({ session_id: "s1", tool_name: "Agent", tool_input: { prompt: "p" } }, {}, NOW)).toBe(false);
    expect(stashBrief(agentCall("p", "coder", { session_id: "../x" }), {}, NOW)).toBe(false);
    expect(existsSync(join(beatDir("s1"), "briefs"))).toBe(false);
  });

  test("the pending files stay bounded", () => {
    for (let i = 0; i < 40; i++) stashBrief(agentCall(`b${i}`), {}, NOW + i);
    expect(readdirSync(join(beatDir("s1"), "briefs")).length).toBeLessThanOrEqual(16);
  });
});
