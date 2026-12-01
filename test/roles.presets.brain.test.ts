import { expect, test } from "bun:test";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";

test("the manager preset tells managers to save brain notes with the CLI, not a BRAIN-UPDATE block", () => {
  const p = PRESET_ROLES.find((r) => r.name === "manager")!.prompt;
  expect(p).not.toContain("BRAIN-UPDATE");
  expect(p).toContain('claude-manager brain add "<text>" --section <s> [--why "<why>"]');
  expect(p).toContain("brain done <id>");
});

test("the manager preset tells managers how to reply to the owner", () => {
  const p = PRESET_ROLES.find((r) => r.name === "manager")!.prompt;
  expect(p).toContain("## Replying to the owner");
  expect(p).toContain("First sentence is the result: done / not done / needs your decision.");
  expect(p).toContain("Keep every important fact, finding, risk and recommendation");
  expect(p).toContain("One question at a time, with a clear recommendation, answerable yes/no.");
});
