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
  expect(p).toContain("## Talking to the owner");
  expect(p).toContain("- Report: result first,");
  expect(p).toContain("At most one yes/no question, with your recommendation.");
});
