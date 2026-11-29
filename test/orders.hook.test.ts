import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { handlePrompt } from "../src/commands/hook.prompt.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { orderedCaps } from "../src/policy/policy.orders.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const S = "11111111-2222-4333-8444-555555555555"; // test-only session id
const PID = "aaaaaaaa-1111-4222-8333-444444444444"; // test-only prompt id
const NOW = new Date("2026-11-29T10:00:00Z");
const transcript = () => join(home.claude, "projects", "-test-project", `${S}.jsonl`);
const userRec = (text: string) =>
  JSON.stringify({ type: "user", promptId: PID, origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: text } });
const prompt = (text: string, more: Record<string, unknown> = {}) =>
  handlePrompt({ session_id: S, prompt: text, transcript_path: transcript(), prompt_id: PID, ...more }, { now: NOW, verifyWaitMs: 0 });
const caps = () => orderedCaps(nodePolicyFs, S, NOW);

describe("hook user-prompt-submit", () => {
  test("an order is honoured after the transcript check; a later 'jangan push' revokes it", async () => {
    mkdirSync(dirname(transcript()), { recursive: true });
    writeFileSync(transcript(), `${userRec("push ke origin")}\n`);
    expect(await prompt("push ke origin")).toEqual(["push"]);
    expect(caps()).toEqual(["push"]);
    await prompt("jangan push dulu");
    expect(caps()).toEqual([]);
  });

  test("a machine-delivered turn orders nothing; a bad session id writes nothing", async () => {
    expect(await prompt("<task-notification>push</task-notification>")).toEqual([]);
    expect(await prompt("push", { session_id: "../evil" })).toEqual([]);
    expect(caps()).toEqual([]);
  });
});
